import { allowed, denyAll, type AccessRequest, type Authorize, type FileAction, type Principal } from './authorize.ts';
import { partLength, type DownloadLink, type FilesLimits, type FileView, type Presigned, type SignRequest, type StartUpload, type UploadStarted } from './client.ts';
import type { FilesConfig } from './config.ts';
import { FilesError } from './errors.ts';
import { isFileId, newFileId, objectKey, ownerPrefix, segment } from './keys.ts';
import { checkUpload, contentDisposition, mayShowInline, usesMultipart } from './limits.ts';
import type { FileRecord, FileRepository } from './repository.ts';
import type { ObjectStore, PresignOp } from './storage.ts';

/**
 * What happened to a file, for later processing: a virus scan, thumbnails,
 * search. Emitted after the change is stored. For delivery that must not be
 * lost, write the event to an outbox in the hook instead of sending it.
 */
export type FilesEvent =
  | { readonly type: 'file.uploaded'; readonly file: FileRecord }
  | { readonly type: 'file.deleted'; readonly file: FileRecord }
  | { readonly type: 'file.erased'; readonly file: FileRecord };

export interface FilesServiceOptions {
  readonly config: Pick<FilesConfig, 'keyPrefix' | 'limits' | 'expiries' | 'tenantQuotaBytes'>;
  readonly store: ObjectStore;
  readonly repository: FileRepository;
  /** Who may do what. Without it, everything is denied. */
  readonly authorize?: Authorize;
  /** The quota of a tenant in bytes; `config.tenantQuotaBytes` without it. */
  readonly quotaBytes?: (tenant: string) => number | Promise<number>;
  readonly onEvent?: (event: FilesEvent) => void | Promise<void>;
  /** A failing `onEvent` does not undo the change; it lands here (default: `console.error`). */
  readonly onEventError?: (error: unknown, event: FilesEvent) => void;
  readonly now?: () => Date;
}

export function toView(file: FileRecord): FileView {
  return {
    id: file.id,
    owner: file.owner,
    name: file.name,
    size: file.size,
    type: file.type,
    status: file.status,
    createdAt: file.createdAt.toISOString(),
    readyAt: file.readyAt?.toISOString() ?? null,
  };
}

const UPLOAD_ID = /^[\x21-\x7e]{1,1024}$/;

export type FilesService = ReturnType<typeof createFilesService>;

/**
 * Files for many tenants in one bucket. Every call takes the authenticated
 * principal; its tenant scopes every key and query, and `authorize` is asked
 * before anything is signed, listed or deleted.
 */
export function createFilesService(options: FilesServiceOptions) {
  const { config, store, repository } = options;
  const { limits, expiries } = config;
  const authorize = options.authorize ?? denyAll;
  const now = options.now ?? (() => new Date());

  function checkPrincipal(principal: Principal): void {
    segment(principal.tenant, 'tenant');
    if (typeof principal.subject !== 'string' || principal.subject === '') throw new FilesError('unauthenticated', 'no subject');
  }

  async function demand(principal: Principal, action: FileAction, request: Omit<AccessRequest, 'principal' | 'action' | 'tenant'>): Promise<void> {
    if (!(await allowed(authorize, { principal, action, tenant: principal.tenant, ...request }))) {
      throw new FilesError('forbidden', `not allowed to ${action} here`);
    }
  }

  /** A file of the principal's tenant, or not found. Another tenant's file is simply not there. */
  async function fileOf(principal: Principal, fileId: string): Promise<FileRecord> {
    checkPrincipal(principal);
    if (!isFileId(fileId)) throw new FilesError('not_found', 'no such file');
    const file = await repository.get(principal.tenant, fileId);
    if (file === undefined) throw new FilesError('not_found', 'no such file');
    return file;
  }

  async function emit(event: FilesEvent): Promise<void> {
    try {
      await options.onEvent?.(event);
    } catch (error) {
      (options.onEventError ?? ((e) => console.error('files: event hook failed', e)))(error, event);
    }
  }

  const windowClosed = (file: FileRecord) => file.createdAt.getTime() + expiries.uploadWindowSeconds * 1000 < now().getTime();

  async function eraseFile(file: FileRecord): Promise<void> {
    if (file.status === 'pending' && file.uploadId !== null) await store.abortMultipart(file.key, file.uploadId);
    await store.deleteObject(file.key);
    await repository.remove(file.tenant, file.id);
    await emit({ type: 'file.erased', file });
  }

  /** Which S3 operation a sign request is, checked against the pending file. */
  function operation(file: FileRecord, request: SignRequest): PresignOp {
    const { method, uploadId, partNumber } = request;
    const multipart = usesMultipart(limits, file.size);
    if (uploadId === undefined) {
      if (partNumber !== undefined) throw new FilesError('invalid', 'a part needs an uploadId');
      if (method === 'PUT') {
        if (multipart) throw new FilesError('conflict', 'this file must go up as a multipart upload');
        return { kind: 'put', key: file.key, size: file.size, type: file.type };
      }
      if (method === 'POST') {
        if (!multipart) throw new FilesError('conflict', 'this file must go up in one PUT');
        return { kind: 'create', key: file.key, type: file.type };
      }
      throw new FilesError('invalid', `${method} needs an uploadId`);
    }
    if (!multipart) throw new FilesError('conflict', 'this file must go up in one PUT');
    if (!UPLOAD_ID.test(uploadId)) throw new FilesError('invalid', 'malformed uploadId');
    if (file.uploadId !== null && file.uploadId !== uploadId) throw new FilesError('conflict', 'another multipart upload is already running for this file');
    if (method === 'PUT') {
      const size = partNumber === undefined ? undefined : partLength(file.size, limits.partBytes, partNumber);
      if (partNumber === undefined || size === undefined) throw new FilesError('invalid', 'no such part');
      return { kind: 'part', key: file.key, uploadId, partNumber, size };
    }
    if (partNumber !== undefined) throw new FilesError('invalid', 'only a PUT carries a partNumber');
    if (method === 'POST') return { kind: 'complete', key: file.key, uploadId };
    if (method === 'GET') return { kind: 'list-parts', key: file.key, uploadId };
    return { kind: 'abort', key: file.key, uploadId };
  }

  return {
    /** What the browser may upload, for its own checks before it asks. */
    limits(): FilesLimits {
      return {
        maxFileBytes: limits.maxFileBytes,
        multipartThresholdBytes: limits.multipartThresholdBytes,
        partBytes: limits.partBytes,
        allowedTypes: limits.allowedTypes,
      };
    },

    /**
     * Registers a pending file: checks name, size and type, asks `authorize`,
     * reserves its bytes against the tenant's quota and chooses its key.
     */
    async start(principal: Principal, input: StartUpload): Promise<UploadStarted> {
      checkPrincipal(principal);
      const owner = segment(input.owner ?? principal.subject, 'owner');
      const upload = checkUpload(limits, input);
      await demand(principal, 'upload', { owner, upload });
      const id = newFileId();
      const key = objectKey(config.keyPrefix, principal.tenant, owner, id);
      const quota = await (options.quotaBytes?.(principal.tenant) ?? config.tenantQuotaBytes);
      const file = { id, tenant: principal.tenant, owner, key, ...upload, createdAt: now() };
      if ((await repository.insertPending(file, quota)) === 'quota_exceeded') {
        throw new FilesError('quota_exceeded', 'the organisation has no room left for this file');
      }
      return { file: toView({ ...file, checksum: null, status: 'pending', uploadId: null, readyAt: null, deletedAt: null }), key };
    },

    /**
     * Presigns one S3 request of a pending upload (Uppy's `signRequest`). The
     * key must be the one `start` chose; size, type and part lengths come from
     * the stored file, never from the request.
     */
    async sign(principal: Principal, request: SignRequest): Promise<Presigned> {
      checkPrincipal(principal);
      if (typeof request.key !== 'string' || !['PUT', 'POST', 'GET', 'DELETE'].includes(request.method)) throw new FilesError('invalid', 'malformed sign request');
      const file = await repository.findByKey(principal.tenant, request.key);
      if (file === undefined || file.deletedAt !== null) throw new FilesError('not_found', 'no such upload');
      await demand(principal, 'upload', { owner: file.owner, file });
      if (file.status !== 'pending') throw new FilesError('conflict', 'the file is already uploaded');
      if (windowClosed(file)) throw new FilesError('conflict', 'the upload took too long; start again');
      const op = operation(file, request);
      if ('uploadId' in op && op.kind !== 'abort') await repository.setUploadId(file.tenant, file.id, op.uploadId);
      const presigned = await store.presign(op, expiries.uploadSeconds);
      return { ...presigned, key: file.key, expiresAt: new Date(now().getTime() + expiries.uploadSeconds * 1000).toISOString() };
    },

    /**
     * After the browser finished: compares the stored object with what was
     * announced (size and type) and marks the file ready. A mismatch deletes
     * the object and the file.
     */
    async complete(principal: Principal, fileId: string): Promise<FileView> {
      const file = await fileOf(principal, fileId);
      if (file.deletedAt !== null) throw new FilesError('not_found', 'no such file');
      await demand(principal, 'upload', { owner: file.owner, file });
      if (file.status === 'ready') return toView(file);
      const head = await store.head(file.key);
      if (head === undefined) throw new FilesError('conflict', 'nothing uploaded yet');
      const type = head.type.split(';')[0]?.trim().toLowerCase();
      if (head.size !== file.size || type !== file.type) {
        await store.deleteObject(file.key);
        await repository.remove(file.tenant, file.id);
        throw new FilesError('verification_failed', 'the uploaded object does not match the announced size or type');
      }
      const ready = await repository.markReady(file.tenant, file.id, head.etag, now());
      if (ready === undefined) throw new FilesError('not_found', 'no such file');
      await emit({ type: 'file.uploaded', file: ready });
      return toView(ready);
    },

    /** Drops a pending upload: aborts it in the store and frees its quota. */
    async cancel(principal: Principal, fileId: string): Promise<void> {
      const file = await fileOf(principal, fileId);
      await demand(principal, 'upload', { owner: file.owner, file });
      if (file.status !== 'pending') throw new FilesError('conflict', 'the file is uploaded; delete it instead');
      if (file.uploadId !== null) await store.abortMultipart(file.key, file.uploadId);
      await store.deleteObject(file.key);
      await repository.remove(file.tenant, file.id);
    },

    /** Ready files of one owner, or of the whole tenant when `owner` is left out. */
    async list(principal: Principal, owner?: string): Promise<FileView[]> {
      checkPrincipal(principal);
      if (owner !== undefined) segment(owner, 'owner');
      await demand(principal, 'list', { owner });
      return (await repository.list(principal.tenant, owner)).map(toView);
    },

    /** A short-lived download URL. Saved as an attachment unless `inline` is asked and the type is safe to show. */
    async download(principal: Principal, fileId: string, inline = false): Promise<DownloadLink> {
      const file = await fileOf(principal, fileId);
      if (file.status !== 'ready' || file.deletedAt !== null) throw new FilesError('not_found', 'no such file');
      await demand(principal, 'download', { owner: file.owner, file });
      const disposition = contentDisposition(inline && mayShowInline(limits, file.type) ? 'inline' : 'attachment', file.name);
      const { url } = await store.presign({ kind: 'get', key: file.key, type: file.type, disposition }, expiries.downloadSeconds);
      return { url, expiresAt: new Date(now().getTime() + expiries.downloadSeconds * 1000).toISOString() };
    },

    /** Soft delete: hidden at once, bytes kept until `purgeDeleted` or `erase`. */
    async remove(principal: Principal, fileId: string): Promise<void> {
      const file = await fileOf(principal, fileId);
      if (file.deletedAt !== null) return;
      await demand(principal, 'delete', { owner: file.owner, file });
      const deleted = await repository.softDelete(file.tenant, file.id, now());
      if (deleted !== undefined) await emit({ type: 'file.deleted', file: deleted });
    },

    /** Hard delete: the object and the row, now. */
    async erase(principal: Principal, fileId: string): Promise<void> {
      const file = await fileOf(principal, fileId);
      await demand(principal, 'erase', { owner: file.owner, file });
      await eraseFile(file);
    },

    /**
     * Erasure of everything an owner stored (GDPR Art. 17): every row, every
     * object under the owner's prefix, every unfinished multipart upload.
     * Returns how many files were erased.
     */
    async eraseOwner(principal: Principal, owner: string): Promise<number> {
      checkPrincipal(principal);
      segment(owner, 'owner');
      await demand(principal, 'erase', { owner });
      const files = await repository.listByOwner(principal.tenant, owner);
      for (const file of files) await eraseFile(file);
      // Strays: objects of uploads whose rows were lost, parts of abandoned uploads.
      await store.deletePrefix(ownerPrefix(config.keyPrefix, principal.tenant, owner));
      return files.length;
    },

    /**
     * For a scheduled job, without a principal: erases pending uploads older
     * than the upload window and files soft-deleted longer than
     * `retentionSeconds` ago. Returns what it did; run it until both are 0.
     */
    async sweep({ retentionSeconds, batch = 100 }: { retentionSeconds: number; batch?: number }): Promise<{ stale: number; purged: number }> {
      const at = now().getTime();
      const stale = await repository.stalePending(new Date(at - expiries.uploadWindowSeconds * 1000), batch);
      for (const file of stale) {
        if (file.uploadId !== null) await store.abortMultipart(file.key, file.uploadId);
        await store.deleteObject(file.key);
        await repository.remove(file.tenant, file.id);
      }
      const purged = await repository.deletedBefore(new Date(at - retentionSeconds * 1000), batch);
      for (const file of purged) await eraseFile(file);
      return { stale: stale.length, purged: purged.length };
    },
  };
}
