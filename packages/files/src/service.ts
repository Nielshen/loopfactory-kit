import { allowed, denyAll, type AccessRequest, type Authorize, type FileAction, type Principal } from './authorize.ts';
import {
  partLength,
  type DownloadLink,
  type FilePage,
  type FilesLimits,
  type FileView,
  type ListQuery,
  type Presigned,
  type SignRequest,
  type StartUpload,
  type UploadStarted,
} from './client.ts';
import type { FilesConfig } from './config.ts';
import { FilesError } from './errors.ts';
import { incomingKey, isFileId, newFileId, objectKey, ownerPrefix, segment } from './keys.ts';
import { checkUpload, contentDisposition, mayShowInline, usesMultipart } from './limits.ts';
import type { FileRecord, FileRepository, ListCursor } from './repository.ts';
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
    status: file.status === 'ready' ? 'ready' : 'pending',
    createdAt: file.createdAt.toISOString(),
    readyAt: file.readyAt?.toISOString() ?? null,
  };
}

const UPLOAD_ID = /^[\x21-\x7e]{1,1024}$/;
const DEFAULT_PAGE = 100;
const MAX_PAGE = 500;

/** How long one complete may copy and verify before another may take over. */
const VERIFY_LEASE_MS = 15 * 60_000;

function encodeCursor(file: FileRecord): string {
  // Only ready files are listed, and every ready file has its ready time.
  if (file.readyAt === null) throw new Error('files: a listed file has no ready time');
  return Buffer.from(`${file.readyAt.toISOString()}|${file.id}`).toString('base64url');
}

/** The store refused a conditional request: the source changed. */
function preconditionFailed(error: unknown): boolean {
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412 || (error as Error).name === 'PreconditionFailed';
}

function decodeCursor(cursor: string): ListCursor {
  const [at = '', id = ''] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const readyAt = new Date(at);
  if (cursor.length > 200 || Number.isNaN(readyAt.getTime()) || !isFileId(id)) throw new FilesError('invalid', 'malformed cursor');
  return { readyAt, id };
}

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

  /** A live file of the principal's tenant, or not found. Another tenant's file and tombstones are simply not there. */
  async function fileOf(principal: Principal, fileId: string): Promise<FileRecord> {
    checkPrincipal(principal);
    if (!isFileId(fileId)) throw new FilesError('not_found', 'no such file');
    const file = await repository.get(principal.tenant, fileId);
    if (file === undefined || file.status === 'cancelled') throw new FilesError('not_found', 'no such file');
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

  /** Deletes what the store may hold for a file: an open multipart upload, the incoming and the final object. */
  async function deleteBytes(file: FileRecord): Promise<void> {
    if (file.uploadId !== null && file.status !== 'ready') await store.abortMultipart(file.uploadKey, file.uploadId);
    await store.deleteObject(file.uploadKey);
    if (file.key !== file.uploadKey) await store.deleteObject(file.key);
  }

  /**
   * Ends a file: first a tombstone (no more URLs can be signed for it), then
   * its bytes go. The row stays, counting against the quota, while an upload
   * URL signed for it is still valid; the sweep deletes the bytes again and
   * the row once it expired. With `expected`, only if the file still has that
   * status (a racing complete or cancel wins otherwise); false if it did not.
   */
  async function retire(file: FileRecord, erased: boolean, expected?: FileRecord['status']): Promise<boolean> {
    const at = now();
    if (!(await repository.retire(file.tenant, file.id, at, expected))) return false;
    await deleteBytes(file);
    await repository.removeIfExpired(file.tenant, file.id, at);
    if (erased) await emit({ type: 'file.erased', file });
    return true;
  }

  /** The lease holder's part of complete: copy (fenced), check, mark ready, emit. */
  async function verifyAndMark(file: FileRecord, token: string): Promise<FileView> {
    // A retry after a copy that went through finds the incoming object gone and checks the copy.
    if (file.uploadKey !== file.key) {
      const incoming = await store.head(file.uploadKey);
      // Fenced on the ETag just seen: an object PUT again since, by a still-valid URL, is never copied.
      if (incoming !== undefined) {
        await store.copy(file.uploadKey, file.key, incoming.etag);
        await store.deleteObject(file.uploadKey);
      }
    }
    const head = await store.head(file.key);
    if (head === undefined) {
      const current = await repository.get(file.tenant, file.id);
      if (current === undefined || current.status === 'cancelled') throw new FilesError('not_found', 'no such file');
      await repository.releaseVerify(file.tenant, file.id, token);
      throw new FilesError('conflict', 'nothing uploaded yet');
    }
    const type = head.type.split(';')[0]?.trim().toLowerCase();
    if (head.size !== file.size || type !== file.type) {
      await retire(file, false, 'pending');
      throw new FilesError('verification_failed', 'the uploaded object does not match the announced size or type');
    }
    const ready = await repository.markReady(file.tenant, file.id, token, head.etag, now());
    if (ready === undefined) {
      const current = await repository.get(file.tenant, file.id);
      // Another complete took over after the lease ran out and finished: its answer stands.
      if (current?.status === 'ready') return toView(current);
      // Cancelled or erased while it was being checked: the bytes go too.
      await deleteBytes(file);
      throw new FilesError('not_found', 'no such file');
    }
    await emit({ type: 'file.uploaded', file: ready });
    return toView(ready);
  }

  /** Which S3 operation a sign request is, checked against the pending file. */
  async function operation(file: FileRecord, request: SignRequest): Promise<PresignOp> {
    const { method, uploadId, partNumber } = request;
    const multipart = usesMultipart(limits, file.size);
    if (uploadId === undefined) {
      if (partNumber !== undefined) throw new FilesError('invalid', 'a part needs an uploadId');
      if (method === 'PUT') {
        if (multipart) throw new FilesError('conflict', 'this file must go up as a multipart upload');
        return { kind: 'put', key: file.uploadKey, size: file.size, type: file.type };
      }
      if (method === 'POST') {
        if (!multipart) throw new FilesError('conflict', 'this file must go up in one PUT');
        if (file.uploadId !== null) throw new FilesError('conflict', 'a multipart upload is already running for this file');
        return { kind: 'create', key: file.uploadKey, type: file.type };
      }
      throw new FilesError('invalid', `${method} needs an uploadId`);
    }
    if (!multipart) throw new FilesError('conflict', 'this file must go up in one PUT');
    if (!UPLOAD_ID.test(uploadId)) throw new FilesError('invalid', 'malformed uploadId');
    // Aborting any upload on this key only ever removes data.
    if (method === 'DELETE') {
      if (partNumber !== undefined) throw new FilesError('invalid', 'only a PUT carries a partNumber');
      return { kind: 'abort', key: file.uploadKey, uploadId };
    }
    if (!(await repository.claimUploadId(file.tenant, file.id, uploadId))) {
      throw new FilesError('conflict', 'another multipart upload is already running for this file');
    }
    if (method === 'PUT') {
      const size = partNumber === undefined ? undefined : partLength(file.size, limits.partBytes, partNumber);
      if (partNumber === undefined || size === undefined) throw new FilesError('invalid', 'no such part');
      return { kind: 'part', key: file.uploadKey, uploadId, partNumber, size };
    }
    if (partNumber !== undefined) throw new FilesError('invalid', 'only a PUT carries a partNumber');
    if (method === 'POST') return { kind: 'complete', key: file.uploadKey, uploadId };
    return { kind: 'list-parts', key: file.uploadKey, uploadId };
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
     * reserves its bytes against the tenant's quota and chooses its keys.
     */
    async start(principal: Principal, input: StartUpload): Promise<UploadStarted> {
      checkPrincipal(principal);
      const owner = segment(input.owner ?? principal.subject, 'owner');
      const upload = checkUpload(limits, input);
      await demand(principal, 'upload', { owner, upload });
      const id = newFileId();
      const key = objectKey(config.keyPrefix, principal.tenant, owner, id);
      // Multipart objects stay where they were assembled: once complete, no URL can write there again.
      const uploadKey = usesMultipart(limits, upload.size) ? key : incomingKey(config.keyPrefix, principal.tenant, owner, id);
      const quota = await (options.quotaBytes?.(principal.tenant) ?? config.tenantQuotaBytes);
      const file = { id, tenant: principal.tenant, owner, key, uploadKey, ...upload, createdAt: now() };
      if ((await repository.insertPending(file, quota)) === 'quota_exceeded') {
        throw new FilesError('quota_exceeded', 'the organisation has no room left for this file');
      }
      const view = toView({ ...file, checksum: null, status: 'pending', uploadId: null, signedUntil: null, readyAt: null, deletedAt: null });
      return { file: view, key: uploadKey };
    },

    /**
     * Presigns one S3 request of a pending upload (Uppy's `signRequest`). The
     * key must be the upload key `start` chose; size, type and part lengths
     * come from the stored file, never from the request. The URL's expiry is
     * recorded before it is handed out.
     */
    async sign(principal: Principal, request: SignRequest): Promise<Presigned> {
      checkPrincipal(principal);
      if (typeof request.key !== 'string' || !['PUT', 'POST', 'GET', 'DELETE'].includes(request.method)) throw new FilesError('invalid', 'malformed sign request');
      const file = await repository.findByUploadKey(principal.tenant, request.key);
      if (file === undefined || file.status === 'cancelled' || file.deletedAt !== null) throw new FilesError('not_found', 'no such upload');
      await demand(principal, 'upload', { owner: file.owner, file });
      if (file.status !== 'pending') throw new FilesError('conflict', 'the file is already uploaded');
      if (windowClosed(file)) throw new FilesError('conflict', 'the upload took too long; start again');
      const op = await operation(file, request);
      const expiresAt = new Date(now().getTime() + expiries.uploadSeconds * 1000);
      // Recorded first: a file cancelled meanwhile refuses, and a cancel after this sees the URL.
      if (!(await repository.extendSigned(file.tenant, file.id, expiresAt))) throw new FilesError('not_found', 'no such upload');
      const presigned = await store.presign(op, expiries.uploadSeconds);
      return { ...presigned, key: file.uploadKey, expiresAt: expiresAt.toISOString() };
    },

    /**
     * After the browser finished. A single PUT is copied to the file's final
     * key, which no URL can write to, and the copy is checked (size and type
     * as announced), so the verified bytes cannot be swapped by reusing the
     * upload URL. A mismatch ends the file.
     */
    async complete(principal: Principal, fileId: string): Promise<FileView> {
      const file = await fileOf(principal, fileId);
      if (file.deletedAt !== null) throw new FilesError('not_found', 'no such file');
      await demand(principal, 'upload', { owner: file.owner, file });
      if (file.status === 'ready') return toView(file);
      // Only one complete copies and verifies; the others wait for its answer.
      const token = crypto.randomUUID();
      const at = now();
      if (!(await repository.claimVerify(file.tenant, file.id, token, new Date(at.getTime() + VERIFY_LEASE_MS), at))) {
        const current = await repository.get(file.tenant, file.id);
        if (current?.status === 'ready') return toView(current);
        if (current === undefined || current.status === 'cancelled') throw new FilesError('not_found', 'no such file');
        throw new FilesError('conflict', 'the upload is being checked; try again shortly');
      }
      try {
        return await verifyAndMark(file, token);
      } catch (error) {
        // Whatever failed (the store, the database), the next complete may try at once.
        await repository.releaseVerify(file.tenant, file.id, token).catch(() => undefined);
        if (preconditionFailed(error)) {
          const current = await repository.get(file.tenant, file.id);
          if (current?.status === 'ready') return toView(current);
          throw new FilesError('conflict', 'the upload changed while it was checked; try again');
        }
        throw error;
      }
    },

    /** Drops a pending upload: aborts it in the store; its bytes count until its URLs expired. */
    async cancel(principal: Principal, fileId: string): Promise<void> {
      const file = await fileOf(principal, fileId);
      await demand(principal, 'upload', { owner: file.owner, file });
      if (file.status !== 'pending' || !(await retire(file, false, 'pending'))) throw new FilesError('conflict', 'the file is uploaded; delete it instead');
    },

    /**
     * Ready files of one owner, or of the tenant when `owner` is left out, a
     * page at a time, newest ready first: a file that becomes ready later
     * appears on top of a fresh first page, never behind a cursor.
     */
    async list(principal: Principal, query: ListQuery = {}): Promise<FilePage> {
      checkPrincipal(principal);
      const { owner } = query;
      if (owner !== undefined) segment(owner, 'owner');
      const limit = query.limit ?? DEFAULT_PAGE;
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) throw new FilesError('invalid', `limit must be 1 to ${MAX_PAGE}`);
      const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
      await demand(principal, 'list', { owner });
      const rows = await repository.list(principal.tenant, { limit: limit + 1, ...(owner === undefined ? {} : { owner }), ...(after === undefined ? {} : { after }) });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return { files: page.map(toView), next: rows.length > limit && last !== undefined ? encodeCursor(last) : null };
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

    /** Soft delete: hidden at once, bytes kept until the sweep or `erase`. A pending file is cancelled instead, without an event. */
    async remove(principal: Principal, fileId: string): Promise<void> {
      const file = await fileOf(principal, fileId);
      await demand(principal, 'delete', { owner: file.owner, file });
      if (file.deletedAt !== null) return;
      // Pending: it never was a file for anyone, so it just ends. If it became ready meanwhile, it is soft-deleted below.
      if (file.status === 'pending' && (await retire(file, false, 'pending'))) return;
      // Only a ready file becomes deleted, and only the call that did it emits: not after a cancel, not after an erase.
      const deleted = await repository.softDelete(file.tenant, file.id, now());
      if (deleted !== undefined) await emit({ type: 'file.deleted', file: deleted });
    },

    /** Hard delete: the bytes now, the row as soon as no upload URL for it is valid. */
    async erase(principal: Principal, fileId: string): Promise<void> {
      const file = await fileOf(principal, fileId);
      await demand(principal, 'erase', { owner: file.owner, file });
      await retire(file, true);
    },

    /**
     * Erasure of everything an owner stored (GDPR Art. 17): every file, every
     * object under the owner's prefix, every unfinished multipart upload.
     * Names are erased at once; a tombstone with size and owner stays until
     * the first sweep after its upload URLs expired. Returns how many files
     * were erased.
     */
    async eraseOwner(principal: Principal, owner: string): Promise<number> {
      checkPrincipal(principal);
      segment(owner, 'owner');
      await demand(principal, 'erase', { owner });
      const files = (await repository.listByOwner(principal.tenant, owner)).filter((f) => f.status !== 'cancelled');
      for (const file of files) await retire(file, true);
      // Strays: objects of uploads whose rows were lost, parts of abandoned uploads.
      await store.deletePrefix(ownerPrefix(config.keyPrefix, principal.tenant, owner));
      return files.length;
    },

    /**
     * For a scheduled job, without a principal. Ends pending uploads older than
     * the upload window, erases files soft-deleted longer than
     * `retentionSeconds` ago, deletes the bytes of tombstones and leftover
     * incoming objects once their upload URLs expired. Run it until every
     * count is 0, for example hourly.
     */
    async sweep({ retentionSeconds, batch = 100 }: { retentionSeconds: number; batch?: number }) {
      const at = now();
      const stale = await repository.stalePending(new Date(at.getTime() - expiries.uploadWindowSeconds * 1000), batch);
      for (const file of stale) await retire(file, false, 'pending');
      const purged = await repository.deletedBefore(new Date(at.getTime() - retentionSeconds * 1000), batch);
      for (const file of purged) await retire(file, true, 'ready');
      const tombstones = await repository.tombstonesDue(at, batch);
      for (const file of tombstones) {
        // A URL may have written again after the tombstone; it cannot any more.
        await deleteBytes(file);
        await repository.removeIfExpired(file.tenant, file.id, at);
      }
      const leftovers = await repository.leftoversDue(at, batch);
      for (const file of leftovers) {
        await store.deleteObject(file.uploadKey);
        await repository.clearSigned(file.tenant, file.id);
      }
      return { stale: stale.length, purged: purged.length, tombstones: tombstones.length, leftovers: leftovers.length };
    },
  };
}
