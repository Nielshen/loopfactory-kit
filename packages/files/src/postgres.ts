import { readFile } from 'node:fs/promises';
import { ERASED_NAME, type FileRecord, type FileRepository, type NewFile } from './repository.ts';

/** Runs one statement with `$1`-style parameters. */
export interface SqlQueryable {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

/**
 * The little the repository needs from a Postgres client: `query` and a
 * transaction. PGlite fits as it is; `pg` and `Bun.sql` need a few lines (see
 * the README).
 */
export interface SqlClient extends SqlQueryable {
  transaction<T>(run: (tx: SqlQueryable) => Promise<T>): Promise<T>;
}

/** The migration's SQL, from `migrations/0001_files.sql`. */
export function migrationSql(): Promise<string> {
  return readFile(new URL('../migrations/0001_files.sql', import.meta.url), 'utf8');
}

/** Creates the `files` table and its indexes if they are missing. */
export async function migrate(sql: SqlClient): Promise<void> {
  const text = await migrationSql();
  await sql.transaction(async (tx) => {
    // One statement at a time: some clients refuse several in one prepared query.
    for (const statement of text.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) {
      await tx.query(statement);
    }
  });
}

interface Row {
  id: string;
  tenant: string;
  owner: string;
  object_key: string;
  upload_key: string;
  name: string;
  size: string | number | bigint;
  content_type: string;
  checksum: string | null;
  status: FileRecord['status'];
  upload_id: string | null;
  signed_until: Date | string | null;
  created_at: Date | string;
  ready_at: Date | string | null;
  deleted_at: Date | string | null;
}

const date = (value: Date | string) => (value instanceof Date ? value : new Date(value));
const maybeDate = (value: Date | string | null) => (value === null ? null : date(value));

function record(row: Row): FileRecord {
  return {
    id: row.id,
    tenant: row.tenant,
    owner: row.owner,
    key: row.object_key,
    uploadKey: row.upload_key,
    name: row.name,
    size: Number(row.size),
    type: row.content_type,
    checksum: row.checksum,
    status: row.status,
    uploadId: row.upload_id,
    signedUntil: maybeDate(row.signed_until),
    createdAt: date(row.created_at),
    readyAt: maybeDate(row.ready_at),
    deletedAt: maybeDate(row.deleted_at),
  };
}

const COLUMNS = 'id, tenant, owner, object_key, upload_key, name, size, content_type, checksum, status, upload_id, signed_until, created_at, ready_at, deleted_at';

/** Every row once, a ready file twice while its incoming key could still be written (see `chargedBytes`). */
const USED =
  "SELECT coalesce(sum(size + CASE WHEN status = 'ready' AND signed_until IS NOT NULL AND upload_key <> object_key THEN size ELSE 0 END), 0) AS used FROM files WHERE tenant = $1";

/** A `FileRepository` on the `files` table. Every statement but the sweeper's names the tenant. */
export function postgresFileRepository(sql: SqlClient): FileRepository {
  const one = async (text: string, params: unknown[]) => {
    const { rows } = await sql.query<Row>(text, params);
    return rows[0] === undefined ? undefined : record(rows[0]);
  };
  const many = async (text: string, params: unknown[]) => (await sql.query<Row>(text, params)).rows.map(record);
  return {
    insertPending: (file: NewFile, quotaBytes: number) =>
      sql.transaction(async (tx) => {
        // Serialises uploads of one tenant, so the sum below is not stale when the row goes in.
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7411))', [`files:${file.tenant}`]);
        const { rows } = await tx.query<{ used: string | number | bigint }>(USED, [file.tenant]);
        if (Number(rows[0]?.used ?? 0) + file.size > quotaBytes) return 'quota_exceeded' as const;
        await tx.query(
          'INSERT INTO files (id, tenant, owner, object_key, upload_key, name, size, content_type, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
          [file.id, file.tenant, file.owner, file.key, file.uploadKey, file.name, file.size, file.type, file.createdAt.toISOString()],
        );
        return 'inserted' as const;
      }),
    get: (tenant, id) => one(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND id = $2`, [tenant, id]),
    findByUploadKey: (tenant, key) => one(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND upload_key = $2`, [tenant, key]),
    async extendSigned(tenant, id, until) {
      const { rows } = await sql.query(
        "UPDATE files SET signed_until = GREATEST(coalesce(signed_until, $3), $3) WHERE tenant = $1 AND id = $2 AND status = 'pending' AND deleted_at IS NULL RETURNING id",
        [tenant, id, until.toISOString()],
      );
      return rows.length === 1;
    },
    async claimUploadId(tenant, id, uploadId) {
      // One statement under the row lock: of two racing ids, exactly one wins.
      const { rows } = await sql.query<{ upload_id: string }>(
        "UPDATE files SET upload_id = coalesce(upload_id, $3) WHERE tenant = $1 AND id = $2 AND status = 'pending' AND deleted_at IS NULL RETURNING upload_id",
        [tenant, id, uploadId],
      );
      return rows[0]?.upload_id === uploadId;
    },
    async claimVerify(tenant, id, token, until, now) {
      // Compare-and-set under the row lock: of two completes, one holds the right.
      const { rows } = await sql.query(
        "UPDATE files SET verify_token = $3, verify_until = $4 WHERE tenant = $1 AND id = $2 AND status = 'pending' AND deleted_at IS NULL AND (verify_until IS NULL OR verify_until < $5) RETURNING id",
        [tenant, id, token, until.toISOString(), now.toISOString()],
      );
      return rows.length === 1;
    },
    async releaseVerify(tenant, id, token) {
      await sql.query('UPDATE files SET verify_token = NULL, verify_until = NULL WHERE tenant = $1 AND id = $2 AND verify_token = $3', [tenant, id, token]);
    },
    markReady: (tenant, id, token, checksum, at) =>
      // Only the holder of the verify right makes the change, and only it gets the row back.
      one(
        `UPDATE files SET status = 'ready', checksum = $4, ready_at = $5, verify_token = NULL, verify_until = NULL WHERE tenant = $1 AND id = $2 AND status = 'pending' AND deleted_at IS NULL AND verify_token = $3 RETURNING ${COLUMNS}`,
        [tenant, id, token, checksum, at.toISOString()],
      ),
    list(tenant, { owner, after, limit }) {
      const params: unknown[] = [tenant, limit];
      let where = "tenant = $1 AND status = 'ready' AND deleted_at IS NULL";
      if (owner !== undefined) {
        params.push(owner);
        where += ` AND owner = $${params.length}`;
      }
      if (after !== undefined) {
        params.push(after.readyAt.toISOString(), after.id);
        where += ` AND (ready_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
      }
      return many(`SELECT ${COLUMNS} FROM files WHERE ${where} ORDER BY ready_at DESC, id DESC LIMIT $2`, params);
    },
    listByOwner: (tenant, owner) => many(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND owner = $2`, [tenant, owner]),
    async softDelete(tenant, id, at) {
      await sql.query('UPDATE files SET deleted_at = $3 WHERE tenant = $1 AND id = $2 AND deleted_at IS NULL', [tenant, id, at.toISOString()]);
      return one(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND id = $2`, [tenant, id]);
    },
    async retire(tenant, id, at, expected) {
      const { rows } = await sql.query(
        "UPDATE files SET status = 'cancelled', name = $3, deleted_at = coalesce(deleted_at, $4), verify_token = NULL, verify_until = NULL WHERE tenant = $1 AND id = $2 AND ($5::text IS NULL OR status = $5) RETURNING id",
        [tenant, id, ERASED_NAME, at.toISOString(), expected ?? null],
      );
      return rows.length === 1;
    },
    async removeIfExpired(tenant, id, now) {
      const { rows } = await sql.query(
        "DELETE FROM files WHERE tenant = $1 AND id = $2 AND status = 'cancelled' AND (signed_until IS NULL OR signed_until < $3) RETURNING id",
        [tenant, id, now.toISOString()],
      );
      return rows.length === 1;
    },
    async clearSigned(tenant, id) {
      await sql.query('UPDATE files SET signed_until = NULL WHERE tenant = $1 AND id = $2', [tenant, id]);
    },
    async usedBytes(tenant) {
      const { rows } = await sql.query<{ used: string | number | bigint }>(USED, [tenant]);
      return Number(rows[0]?.used ?? 0);
    },
    stalePending: (before, limit) =>
      many(`SELECT ${COLUMNS} FROM files WHERE status = 'pending' AND created_at < $1 ORDER BY created_at LIMIT $2`, [before.toISOString(), limit]),
    deletedBefore: (before, limit) =>
      many(`SELECT ${COLUMNS} FROM files WHERE status = 'ready' AND deleted_at IS NOT NULL AND deleted_at < $1 ORDER BY deleted_at LIMIT $2`, [before.toISOString(), limit]),
    tombstonesDue: (now, limit) =>
      many(`SELECT ${COLUMNS} FROM files WHERE status = 'cancelled' AND (signed_until IS NULL OR signed_until < $1) ORDER BY signed_until NULLS FIRST LIMIT $2`, [
        now.toISOString(),
        limit,
      ]),
    leftoversDue: (now, limit) =>
      many(`SELECT ${COLUMNS} FROM files WHERE status = 'ready' AND signed_until < $1 AND upload_key <> object_key ORDER BY signed_until LIMIT $2`, [now.toISOString(), limit]),
  };
}
