/**
 * `pending` until verified, then `ready`. `cancelled` is a tombstone: the
 * file is gone (cancelled, failed verification, erased or swept), but an
 * upload URL signed for it may still be valid, so its bytes still count
 * against the quota until the sweeper has deleted the object after the URL
 * expired.
 */
export type RecordStatus = 'pending' | 'ready' | 'cancelled';

/** One file's metadata. The bytes live in the object store under `key`. */
export interface FileRecord {
  readonly id: string;
  readonly tenant: string;
  readonly owner: string;
  /** Where the verified bytes live. */
  readonly key: string;
  /** Where the browser uploads to: `incoming/<id>` for a single PUT, `key` itself for multipart. */
  readonly uploadKey: string;
  readonly name: string;
  readonly size: number;
  readonly type: string;
  /** The store's ETag once the upload is verified; `null` while pending. */
  readonly checksum: string | null;
  readonly status: RecordStatus;
  /** The multipart upload id, once the browser started one. */
  readonly uploadId: string | null;
  /** The latest expiry of an upload URL signed for `uploadKey`; cleared once leftovers there are deleted. */
  readonly signedUntil: Date | null;
  readonly createdAt: Date;
  readonly readyAt: Date | null;
  /** Set by a soft delete or when the row became a tombstone. */
  readonly deletedAt: Date | null;
}

export type NewFile = Pick<FileRecord, 'id' | 'tenant' | 'owner' | 'key' | 'uploadKey' | 'name' | 'size' | 'type' | 'createdAt'>;

/** A position in a list: the last row of the page before (lists run by the time files became ready). */
export interface ListCursor {
  readonly readyAt: Date;
  readonly id: string;
}

export interface ListOptions {
  readonly owner?: string;
  readonly after?: ListCursor;
  readonly limit: number;
}

/** What a tombstone keeps of the name: nothing personal. */
export const ERASED_NAME = '(erased)';

/**
 * Where file metadata lives. Every call but the sweeper's is scoped to one
 * tenant, so a query can never return another tenant's row.
 * `postgresFileRepository` is the real one; `memoryFileRepository` is for
 * tests and demos.
 */
export interface FileRepository {
  /**
   * Inserts a pending file if the tenant's bytes (see `usedBytes`) plus this
   * one stay within `quotaBytes`. Check and insert are one step, so two
   * uploads at once cannot both slip past the quota.
   */
  insertPending(file: NewFile, quotaBytes: number): Promise<'inserted' | 'quota_exceeded'>;
  get(tenant: string, id: string): Promise<FileRecord | undefined>;
  findByUploadKey(tenant: string, uploadKey: string): Promise<FileRecord | undefined>;
  /** Records that an upload URL valid until `until` exists; only for a pending file. False if it is not pending any more. */
  extendSigned(tenant: string, id: string, until: Date): Promise<boolean>;
  /** Takes `uploadId` as the file's multipart upload if it has none; true if the file's id is now `uploadId`. */
  claimUploadId(tenant: string, id: string, uploadId: string): Promise<boolean>;
  /**
   * Takes the right to copy and verify a pending file until `until`, unless
   * another call holds it (compare-and-set). Only the holder of `token` may
   * mark the file ready.
   */
  claimVerify(tenant: string, id: string, token: string, until: Date, now: Date): Promise<boolean>;
  /** Gives the right back, for a retry, if `token` still holds it. */
  releaseVerify(tenant: string, id: string, token: string): Promise<void>;
  /** Marks a pending file ready if `token` holds the verify right; the row only for the call that made the change. */
  markReady(tenant: string, id: string, token: string, checksum: string, at: Date): Promise<FileRecord | undefined>;
  /** Ready files that are not deleted, newest ready first; one owner or all. */
  list(tenant: string, options: ListOptions): Promise<FileRecord[]>;
  /** Every row of an owner, tombstones too: for erasure. */
  listByOwner(tenant: string, owner: string): Promise<FileRecord[]>;
  /** Soft-deletes a ready file that is not deleted yet; the row only for the call that made the change. */
  softDelete(tenant: string, id: string, at: Date): Promise<FileRecord | undefined>;
  /** Turns the row into a tombstone (`cancelled`, name erased, deleted), only if its status is still `expected` when given; true if it did. */
  retire(tenant: string, id: string, at: Date, expected?: RecordStatus): Promise<boolean>;
  /** Removes a tombstone whose upload URLs have all expired by `now`; true if it went. */
  removeIfExpired(tenant: string, id: string, now: Date): Promise<boolean>;
  /** Forgets the upload URLs of a ready file once its leftovers are deleted. */
  clearSigned(tenant: string, id: string): Promise<void>;
  /**
   * Bytes the tenant holds or may still receive: every row's size, plus once
   * more for a ready file whose incoming key a still-valid URL could fill.
   */
  usedBytes(tenant: string): Promise<number>;
  /** Across tenants, for the sweeper: pending files created before `before`. */
  stalePending(before: Date, limit: number): Promise<FileRecord[]>;
  /** Across tenants: ready files soft-deleted before `before`. */
  deletedBefore(before: Date, limit: number): Promise<FileRecord[]>;
  /** Across tenants: tombstones whose upload URLs have expired by `now`. */
  tombstonesDue(now: Date, limit: number): Promise<FileRecord[]>;
  /** Across tenants: ready files with an incoming key and expired upload URLs, whose incoming object may still exist. */
  leftoversDue(now: Date, limit: number): Promise<FileRecord[]>;
}

/** Counts a row once, and a ready file twice while its incoming key could still be written. */
export function chargedBytes(r: Pick<FileRecord, 'size' | 'status' | 'signedUntil' | 'key' | 'uploadKey'>): number {
  return r.size + (r.status === 'ready' && r.signedUntil !== null && r.uploadKey !== r.key ? r.size : 0);
}

const readyTime = (r: FileRecord) => r.readyAt?.getTime() ?? 0;
const newestFirst = (a: FileRecord, b: FileRecord) => readyTime(b) - readyTime(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
const isBefore = (r: FileRecord, c: ListCursor) => readyTime(r) < c.readyAt.getTime() || (readyTime(r) === c.readyAt.getTime() && r.id < c.id);

/** A `FileRepository` in memory: tests, demos and the mock console. */
export function memoryFileRepository(): FileRepository & { readonly rows: Map<string, FileRecord> } {
  const rows = new Map<string, FileRecord>();
  /** Verify rights: who may copy and mark ready, until when. */
  const leases = new Map<string, { token: string; until: Date }>();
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
  const used = (tenant: string) => [...rows.values()].filter((r) => r.tenant === tenant).reduce((sum, r) => sum + chargedBytes(r), 0);
  const all = () => [...rows.values()];
  return {
    rows,
    async insertPending(file, quotaBytes) {
      if (used(file.tenant) + file.size > quotaBytes) return 'quota_exceeded';
      rows.set(file.id, { ...file, checksum: null, status: 'pending', uploadId: null, signedUntil: null, readyAt: null, deletedAt: null });
      return 'inserted';
    },
    get: async (tenant, id) => of(tenant, id),
    findByUploadKey: async (tenant, uploadKey) => all().find((r) => r.tenant === tenant && r.uploadKey === uploadKey),
    async extendSigned(tenant, id, until) {
      const row = of(tenant, id);
      if (row?.status !== 'pending' || row.deletedAt !== null) return false;
      if (row.signedUntil === null || row.signedUntil < until) update(tenant, id, { signedUntil: until });
      return true;
    },
    async claimUploadId(tenant, id, uploadId) {
      const row = of(tenant, id);
      if (row?.status !== 'pending' || row.deletedAt !== null) return false;
      if (row.uploadId === null) update(tenant, id, { uploadId });
      return of(tenant, id)?.uploadId === uploadId;
    },
    async claimVerify(tenant, id, token, until, now) {
      const row = of(tenant, id);
      if (row?.status !== 'pending' || row.deletedAt !== null) return false;
      const lease = leases.get(id);
      if (lease !== undefined && lease.until >= now) return false;
      leases.set(id, { token, until });
      return true;
    },
    async releaseVerify(_tenant, id, token) {
      if (leases.get(id)?.token === token) leases.delete(id);
    },
    async markReady(tenant, id, token, checksum, at) {
      const row = of(tenant, id);
      if (row?.status !== 'pending' || row.deletedAt !== null || leases.get(id)?.token !== token) return undefined;
      leases.delete(id);
      return update(tenant, id, { status: 'ready', checksum, readyAt: at });
    },
    list: async (tenant, { owner, after, limit }) =>
      all()
        .filter((r) => r.tenant === tenant && r.status === 'ready' && r.deletedAt === null && (owner === undefined || r.owner === owner) && (after === undefined || isBefore(r, after)))
        .sort(newestFirst)
        .slice(0, limit),
    listByOwner: async (tenant, owner) => all().filter((r) => r.tenant === tenant && r.owner === owner),
    async softDelete(tenant, id, at) {
      const row = of(tenant, id);
      if (row?.status !== 'ready' || row.deletedAt !== null) return undefined;
      return update(tenant, id, { deletedAt: at });
    },
    async retire(tenant, id, at, expected) {
      const row = of(tenant, id);
      if (row === undefined || (expected !== undefined && row.status !== expected)) return false;
      update(tenant, id, { status: 'cancelled', name: ERASED_NAME, deletedAt: row.deletedAt ?? at });
      leases.delete(id);
      return true;
    },
    async removeIfExpired(tenant, id, now) {
      const row = of(tenant, id);
      if (row?.status !== 'cancelled' || (row.signedUntil !== null && row.signedUntil >= now)) return false;
      rows.delete(id);
      leases.delete(id);
      return true;
    },
    async clearSigned(tenant, id) {
      update(tenant, id, { signedUntil: null });
    },
    usedBytes: async (tenant) => used(tenant),
    stalePending: async (cutoff, limit) => all().filter((r) => r.status === 'pending' && r.createdAt < cutoff).slice(0, limit),
    deletedBefore: async (cutoff, limit) => all().filter((r) => r.status === 'ready' && r.deletedAt !== null && r.deletedAt < cutoff).slice(0, limit),
    tombstonesDue: async (now, limit) => all().filter((r) => r.status === 'cancelled' && (r.signedUntil === null || r.signedUntil < now)).slice(0, limit),
    leftoversDue: async (now, limit) =>
      all().filter((r) => r.status === 'ready' && r.signedUntil !== null && r.signedUntil < now && r.uploadKey !== r.key).slice(0, limit),
  };
}
