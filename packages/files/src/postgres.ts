import { readFile } from 'node:fs/promises';
import type { FileRecord, FileRepository, NewFile } from './repository.ts';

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
  name: string;
  size: string | number | bigint;
  content_type: string;
  checksum: string | null;
  status: 'pending' | 'ready';
  upload_id: string | null;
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
    name: row.name,
    size: Number(row.size),
    type: row.content_type,
    checksum: row.checksum,
    status: row.status,
    uploadId: row.upload_id,
    createdAt: date(row.created_at),
    readyAt: maybeDate(row.ready_at),
    deletedAt: maybeDate(row.deleted_at),
  };
}

const COLUMNS = 'id, tenant, owner, object_key, name, size, content_type, checksum, status, upload_id, created_at, ready_at, deleted_at';

/** A `FileRepository` on the `files` table. Every statement names the tenant. */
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
        const { rows } = await tx.query<{ used: string | number | bigint }>('SELECT coalesce(sum(size), 0) AS used FROM files WHERE tenant = $1', [file.tenant]);
        if (Number(rows[0]?.used ?? 0) + file.size > quotaBytes) return 'quota_exceeded' as const;
        await tx.query(
          'INSERT INTO files (id, tenant, owner, object_key, name, size, content_type, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [file.id, file.tenant, file.owner, file.key, file.name, file.size, file.type, file.createdAt.toISOString()],
        );
        return 'inserted' as const;
      }),
    get: (tenant, id) => one(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND id = $2`, [tenant, id]),
    findByKey: (tenant, key) => one(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND object_key = $2`, [tenant, key]),
    async setUploadId(tenant, id, uploadId) {
      await sql.query("UPDATE files SET upload_id = $3 WHERE tenant = $1 AND id = $2 AND status = 'pending' AND upload_id IS NULL", [tenant, id, uploadId]);
    },
    async markReady(tenant, id, checksum, at) {
      const updated = await one(
        `UPDATE files SET status = 'ready', checksum = $3, ready_at = $4 WHERE tenant = $1 AND id = $2 AND status = 'pending' AND deleted_at IS NULL RETURNING ${COLUMNS}`,
        [tenant, id, checksum, at.toISOString()],
      );
      if (updated !== undefined) return updated;
      // Already ready (a repeated complete) or gone.
      const row = await one(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND id = $2 AND deleted_at IS NULL`, [tenant, id]);
      return row?.status === 'ready' ? row : undefined;
    },
    list: (tenant, owner) =>
      owner === undefined
        ? many(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND status = 'ready' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1000`, [tenant])
        : many(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND owner = $2 AND status = 'ready' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1000`, [tenant, owner]),
    listByOwner: (tenant, owner) => many(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND owner = $2`, [tenant, owner]),
    async softDelete(tenant, id, at) {
      await sql.query('UPDATE files SET deleted_at = $3 WHERE tenant = $1 AND id = $2 AND deleted_at IS NULL', [tenant, id, at.toISOString()]);
      return one(`SELECT ${COLUMNS} FROM files WHERE tenant = $1 AND id = $2`, [tenant, id]);
    },
    async remove(tenant, id) {
      await sql.query('DELETE FROM files WHERE tenant = $1 AND id = $2', [tenant, id]);
    },
    async usedBytes(tenant) {
      const { rows } = await sql.query<{ used: string | number | bigint }>('SELECT coalesce(sum(size), 0) AS used FROM files WHERE tenant = $1', [tenant]);
      return Number(rows[0]?.used ?? 0);
    },
    stalePending: (before, limit) =>
      many(`SELECT ${COLUMNS} FROM files WHERE status = 'pending' AND created_at < $1 ORDER BY created_at LIMIT $2`, [before.toISOString(), limit]),
    deletedBefore: (before, limit) =>
      many(`SELECT ${COLUMNS} FROM files WHERE deleted_at IS NOT NULL AND deleted_at < $1 ORDER BY deleted_at LIMIT $2`, [before.toISOString(), limit]),
  };
}
