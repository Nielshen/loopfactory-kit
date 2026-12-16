import type { FileStatus } from './client.ts';

/** One file's metadata. The bytes live in the object store under `key`. */
export interface FileRecord {
  readonly id: string;
  readonly tenant: string;
  readonly owner: string;
  readonly key: string;
  readonly name: string;
  readonly size: number;
  readonly type: string;
  /** The store's ETag once the upload is verified; `null` while pending. */
  readonly checksum: string | null;
  readonly status: FileStatus;
  /** The multipart upload id, once the browser started one. */
  readonly uploadId: string | null;
  readonly createdAt: Date;
  readonly readyAt: Date | null;
  /** Set by a soft delete; the bytes stay until the file is erased. */
  readonly deletedAt: Date | null;
}

export type NewFile = Omit<FileRecord, 'checksum' | 'status' | 'uploadId' | 'readyAt' | 'deletedAt'>;

/**
 * Where file metadata lives. Every call is scoped to one tenant, so a query
 * can never return another tenant's row. `postgresFileRepository` is the real
 * one; `memoryFileRepository` is for tests and demos.
 */
export interface FileRepository {
  /**
   * Inserts a pending file if the tenant's files (pending and ready, not yet
   * erased) plus this one stay within `quotaBytes`. The check and the insert
   * are one step, so two uploads at once cannot both slip past the quota.
   */
  insertPending(file: NewFile, quotaBytes: number): Promise<'inserted' | 'quota_exceeded'>;
  get(tenant: string, id: string): Promise<FileRecord | undefined>;
  findByKey(tenant: string, key: string): Promise<FileRecord | undefined>;
  /** Records the multipart upload id of a pending file (first one wins). */
  setUploadId(tenant: string, id: string, uploadId: string): Promise<void>;
  markReady(tenant: string, id: string, checksum: string, at: Date): Promise<FileRecord | undefined>;
  /** Ready files that are not deleted, newest first; one owner or all. */
  list(tenant: string, owner?: string): Promise<FileRecord[]>;
  /** Every row of an owner, deleted and pending ones too: for erasure. */
  listByOwner(tenant: string, owner: string): Promise<FileRecord[]>;
  softDelete(tenant: string, id: string, at: Date): Promise<FileRecord | undefined>;
  /** Removes the row for good. */
  remove(tenant: string, id: string): Promise<void>;
  /** Bytes the tenant holds: pending and ready files, soft-deleted ones too until erased. */
  usedBytes(tenant: string): Promise<number>;
  /** Across tenants, for the sweeper: pending files created before `before`. */
  stalePending(before: Date, limit: number): Promise<FileRecord[]>;
  /** Across tenants, for the sweeper: files soft-deleted before `before`. */
  deletedBefore(before: Date, limit: number): Promise<FileRecord[]>;
}

/** A `FileRepository` in memory: tests, demos and the mock console. */
export function memoryFileRepository(): FileRepository & { readonly rows: Map<string, FileRecord> } {
  const rows = new Map<string, FileRecord>();
  const of = (tenant: string, id: string) => {
    const row = rows.get(id);
    return row?.tenant === tenant ? row : undefined;
  };
  const update = (tenant: string, id: string, change: Partial<FileRecord>) => {
    const row = of(tenant, id);
    if (row === undefined) return undefined;
    const next = { ...row, ...change };
    rows.set(id, next);
    return next;
  };
  const used = (tenant: string) => [...rows.values()].filter((r) => r.tenant === tenant).reduce((sum, r) => sum + r.size, 0);
  const newest = (a: FileRecord, b: FileRecord) => b.createdAt.getTime() - a.createdAt.getTime();
  return {
    rows,
    async insertPending(file, quotaBytes) {
      if (used(file.tenant) + file.size > quotaBytes) return 'quota_exceeded';
      rows.set(file.id, { ...file, checksum: null, status: 'pending', uploadId: null, readyAt: null, deletedAt: null });
      return 'inserted';
    },
    get: async (tenant, id) => of(tenant, id),
    findByKey: async (tenant, key) => [...rows.values()].find((r) => r.tenant === tenant && r.key === key),
    async setUploadId(tenant, id, uploadId) {
      const row = of(tenant, id);
      if (row?.status === 'pending' && row.uploadId === null) update(tenant, id, { uploadId });
    },
    async markReady(tenant, id, checksum, at) {
      const row = of(tenant, id);
      if (row === undefined || row.deletedAt !== null) return undefined;
      if (row.status === 'ready') return row;
      return update(tenant, id, { status: 'ready', checksum, readyAt: at });
    },
    list: async (tenant, owner) =>
      [...rows.values()].filter((r) => r.tenant === tenant && r.status === 'ready' && r.deletedAt === null && (owner === undefined || r.owner === owner)).sort(newest),
    listByOwner: async (tenant, owner) => [...rows.values()].filter((r) => r.tenant === tenant && r.owner === owner),
    async softDelete(tenant, id, at) {
      const row = of(tenant, id);
      if (row === undefined) return undefined;
      return row.deletedAt === null ? update(tenant, id, { deletedAt: at }) : row;
    },
    async remove(tenant, id) {
      if (of(tenant, id) !== undefined) rows.delete(id);
    },
    usedBytes: async (tenant) => used(tenant),
    stalePending: async (before, limit) =>
      [...rows.values()].filter((r) => r.status === 'pending' && r.createdAt < before).slice(0, limit),
    deletedBefore: async (before, limit) =>
      [...rows.values()].filter((r) => r.deletedAt !== null && r.deletedAt < before).slice(0, limit),
  };
}
