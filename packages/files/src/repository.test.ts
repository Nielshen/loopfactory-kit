import { PGlite } from '@electric-sql/pglite';
import { describe, expect, test } from 'bun:test';
import { newFileId } from './keys.ts';
import { migrate, postgresFileRepository } from './postgres.ts';
import { memoryFileRepository, type FileRepository, type NewFile } from './repository.ts';

function newFile(change: Partial<NewFile> = {}): NewFile {
  const id = newFileId();
  return { id, tenant: 'acme', owner: 'alice', key: `files/tenants/acme/owners/alice/${id}`, name: 'a.pdf', size: 100, type: 'application/pdf', createdAt: new Date(), ...change };
}

async function postgres(): Promise<FileRepository> {
  const db = new PGlite();
  await migrate(db);
  await migrate(db); // idempotent
  return postgresFileRepository(db);
}

/** The same contract for both repositories. */
describe.each([
  ['memory', async () => memoryFileRepository() as FileRepository],
  ['postgres (PGlite)', postgres],
])('%s repository', (_name, make) => {
  test('a pending file becomes ready once, with its checksum', async () => {
    const repo = await make();
    const file = newFile();
    expect(await repo.insertPending(file, 1000)).toBe('inserted');
    const pending = await repo.get('acme', file.id);
    expect(pending).toMatchObject({ status: 'pending', checksum: null, uploadId: null, size: 100, type: 'application/pdf', deletedAt: null });
    expect(await repo.findByKey('acme', file.key)).toMatchObject({ id: file.id });
    const at = new Date();
    expect(await repo.markReady('acme', file.id, 'etag-1', at)).toMatchObject({ status: 'ready', checksum: 'etag-1' });
    expect((await repo.markReady('acme', file.id, 'etag-2', new Date()))?.checksum).toBe('etag-1');
    expect((await repo.list('acme', 'alice')).map((f) => f.id)).toEqual([file.id]);
  });

  test('every call is scoped to one tenant', async () => {
    const repo = await make();
    const file = newFile();
    await repo.insertPending(file, 1000);
    expect(await repo.get('other', file.id)).toBeUndefined();
    expect(await repo.findByKey('other', file.key)).toBeUndefined();
    expect(await repo.markReady('other', file.id, 'x', new Date())).toBeUndefined();
    expect(await repo.softDelete('other', file.id, new Date())).toBeUndefined();
    await repo.remove('other', file.id);
    expect(await repo.get('acme', file.id)).toBeDefined();
    expect(await repo.usedBytes('other')).toBe(0);
  });

  test('the quota counts pending, ready and soft-deleted files of the tenant', async () => {
    const repo = await make();
    expect(await repo.insertPending(newFile({ size: 600 }), 1000)).toBe('inserted');
    const second = newFile({ size: 400 });
    expect(await repo.insertPending(second, 1000)).toBe('inserted');
    await repo.softDelete('acme', second.id, new Date());
    expect(await repo.insertPending(newFile({ size: 1 }), 1000)).toBe('quota_exceeded');
    expect(await repo.usedBytes('acme')).toBe(1000);
    await repo.remove('acme', second.id);
    expect(await repo.insertPending(newFile({ size: 1 }), 1000)).toBe('inserted');
  });

  test('concurrent inserts do not overshoot the quota', async () => {
    const repo = await make();
    const results = await Promise.all(Array.from({ length: 10 }, () => repo.insertPending(newFile({ size: 300 }), 1000)));
    expect(results.filter((r) => r === 'inserted')).toHaveLength(3);
    expect(await repo.usedBytes('acme')).toBe(900);
  });

  test('the first upload id sticks', async () => {
    const repo = await make();
    const file = newFile();
    await repo.insertPending(file, 1000);
    await repo.setUploadId('acme', file.id, 'u1');
    await repo.setUploadId('acme', file.id, 'u2');
    expect((await repo.get('acme', file.id))?.uploadId).toBe('u1');
  });

  test('lists only ready, undeleted files, newest first, per owner or tenant', async () => {
    const repo = await make();
    const old = newFile({ createdAt: new Date(Date.now() - 60_000) });
    const fresh = newFile();
    const bobs = newFile({ owner: 'bob' });
    const pending = newFile();
    for (const f of [old, fresh, bobs, pending]) await repo.insertPending(f, 10_000);
    for (const f of [old, fresh, bobs]) await repo.markReady('acme', f.id, 'e', new Date());
    expect((await repo.list('acme', 'alice')).map((f) => f.id)).toEqual([fresh.id, old.id]);
    expect(await repo.list('acme')).toHaveLength(3);
    await repo.softDelete('acme', fresh.id, new Date());
    expect((await repo.list('acme', 'alice')).map((f) => f.id)).toEqual([old.id]);
    expect(await repo.listByOwner('acme', 'alice')).toHaveLength(3);
  });

  test('finds stale pending and long-deleted files for the sweeper', async () => {
    const repo = await make();
    const stale = newFile({ createdAt: new Date(Date.now() - 3600_000) });
    const fresh = newFile();
    const deleted = newFile();
    for (const f of [stale, fresh, deleted]) await repo.insertPending(f, 10_000);
    await repo.markReady('acme', deleted.id, 'e', new Date());
    await repo.softDelete('acme', deleted.id, new Date(Date.now() - 7200_000));
    const before = new Date(Date.now() - 60_000);
    expect((await repo.stalePending(before, 10)).map((f) => f.id)).toEqual([stale.id]);
    expect((await repo.deletedBefore(before, 10)).map((f) => f.id)).toEqual([deleted.id]);
  });
});

describe('the Postgres schema', () => {
  test('refuses bad segments, names and sizes, and a ready file without checksum', async () => {
    const db = new PGlite();
    await migrate(db);
    const insert = (tenant: string, owner: string, name: string, size: number) =>
      db.query('INSERT INTO files (id, tenant, owner, object_key, name, size, content_type) VALUES ($1, $2, $3, $4, $5, $6, $7)', [newFileId(), tenant, owner, newFileId(), name, size, 'x/y']);
    await insert('acme', 'alice', 'a', 1);
    const bad: [string, string, string, number][] = [['../x', 'alice', 'a', 1], ['acme', 'a/b', 'a', 1], ['acme', 'alice', '', 1], ['acme', 'alice', 'a', -1]];
    for (const [tenant, owner, name, size] of bad) {
      await expect(insert(tenant, owner, name, size)).rejects.toThrow();
    }
    await expect(db.query("UPDATE files SET status = 'ready'")).rejects.toThrow();
  });
});
