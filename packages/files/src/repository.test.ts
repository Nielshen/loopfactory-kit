import { PGlite } from '@electric-sql/pglite';
import { describe, expect, test } from 'bun:test';
import { newFileId } from './keys.ts';
import { migrate, postgresFileRepository } from './postgres.ts';
import { memoryFileRepository, type FileRepository, type NewFile } from './repository.ts';

function newFile(change: Partial<NewFile> = {}): NewFile {
  const id = change.id ?? newFileId();
  const key = `files/tenants/acme/owners/${change.owner ?? 'alice'}/${id}`;
  return { id, tenant: 'acme', owner: 'alice', key, uploadKey: key.replace(/\/([^/]+)$/, '/incoming/$1'), name: 'a.pdf', size: 100, type: 'application/pdf', createdAt: new Date(), ...change };
}

async function postgres(): Promise<FileRepository> {
  const db = new PGlite();
  await migrate(db);
  await migrate(db); // idempotent
  return postgresFileRepository(db);
}

const later = (ms: number) => new Date(Date.now() + ms);

/** The same contract for both repositories. */
describe.each([
  ['memory', async () => memoryFileRepository() as FileRepository],
  ['postgres (PGlite)', postgres],
])('%s repository', (_name, make) => {
  test('a pending file becomes ready once, with its checksum', async () => {
    const repo = await make();
    const file = newFile();
    expect(await repo.insertPending(file, 1000)).toBe('inserted');
    expect(await repo.get('acme', file.id)).toMatchObject({ status: 'pending', checksum: null, uploadId: null, signedUntil: null, size: 100, type: 'application/pdf', deletedAt: null });
    expect(await repo.findByUploadKey('acme', file.uploadKey)).toMatchObject({ id: file.id, key: file.key });
    expect(await repo.markReady('acme', file.id, 'etag-1', new Date())).toMatchObject({ status: 'ready', checksum: 'etag-1' });
    expect((await repo.markReady('acme', file.id, 'etag-2', new Date()))?.checksum).toBe('etag-1');
    expect((await repo.list('acme', { owner: 'alice', limit: 10 })).map((f) => f.id)).toEqual([file.id]);
  });

  test('every call is scoped to one tenant', async () => {
    const repo = await make();
    const file = newFile();
    await repo.insertPending(file, 1000);
    expect(await repo.get('other', file.id)).toBeUndefined();
    expect(await repo.findByUploadKey('other', file.uploadKey)).toBeUndefined();
    expect(await repo.markReady('other', file.id, 'x', new Date())).toBeUndefined();
    expect(await repo.softDelete('other', file.id, new Date())).toBeUndefined();
    expect(await repo.extendSigned('other', file.id, later(1000))).toBe(false);
    expect(await repo.claimUploadId('other', file.id, 'u')).toBe(false);
    await repo.retire('other', file.id, new Date());
    expect((await repo.get('acme', file.id))?.status).toBe('pending');
    expect(await repo.usedBytes('other')).toBe(0);
  });

  test('the quota counts pending, ready, soft-deleted and tombstoned files', async () => {
    const repo = await make();
    expect(await repo.insertPending(newFile({ size: 600 }), 1000)).toBe('inserted');
    const second = newFile({ size: 400 });
    expect(await repo.insertPending(second, 1000)).toBe('inserted');
    await repo.extendSigned('acme', second.id, later(60_000));
    await repo.retire('acme', second.id, new Date());
    expect(await repo.insertPending(newFile({ size: 1 }), 1000)).toBe('quota_exceeded');
    expect(await repo.usedBytes('acme')).toBe(1000);
    // Not yet: its URL is still valid.
    expect(await repo.removeIfExpired('acme', second.id, new Date())).toBe(false);
    expect(await repo.removeIfExpired('acme', second.id, later(120_000))).toBe(true);
    expect(await repo.insertPending(newFile({ size: 1 }), 1000)).toBe('inserted');
  });

  test('a ready file counts twice while its incoming key could still be written', async () => {
    const repo = await make();
    const file = newFile({ size: 100 });
    await repo.insertPending(file, 1000);
    await repo.extendSigned('acme', file.id, later(60_000));
    await repo.markReady('acme', file.id, 'e', new Date());
    expect(await repo.usedBytes('acme')).toBe(200);
    expect(await repo.leftoversDue(new Date(), 10)).toEqual([]);
    expect((await repo.leftoversDue(later(120_000), 10)).map((f) => f.id)).toEqual([file.id]);
    await repo.clearSigned('acme', file.id);
    expect(await repo.usedBytes('acme')).toBe(100);
  });

  test('concurrent inserts do not overshoot the quota', async () => {
    const repo = await make();
    const results = await Promise.all(Array.from({ length: 10 }, () => repo.insertPending(newFile({ size: 300 }), 1000)));
    expect(results.filter((r) => r === 'inserted')).toHaveLength(3);
    expect(await repo.usedBytes('acme')).toBe(900);
  });

  test('of two upload ids, exactly one is claimed, also when they race', async () => {
    const repo = await make();
    const file = newFile();
    await repo.insertPending(file, 1000);
    const claims = await Promise.all([repo.claimUploadId('acme', file.id, 'u1'), repo.claimUploadId('acme', file.id, 'u2')]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const winner = claims[0] ? 'u1' : 'u2';
    expect(await repo.claimUploadId('acme', file.id, winner)).toBe(true);
    expect((await repo.get('acme', file.id))?.uploadId).toBe(winner);
  });

  test('signing is recorded only for pending files and only ever extends', async () => {
    const repo = await make();
    const file = newFile();
    await repo.insertPending(file, 1000);
    const far = later(600_000);
    expect(await repo.extendSigned('acme', file.id, far)).toBe(true);
    expect(await repo.extendSigned('acme', file.id, later(1000))).toBe(true);
    expect((await repo.get('acme', file.id))?.signedUntil?.getTime()).toBe(far.getTime());
    await repo.retire('acme', file.id, new Date());
    expect(await repo.extendSigned('acme', file.id, later(900_000))).toBe(false);
    expect(await repo.claimUploadId('acme', file.id, 'late')).toBe(false);
  });

  test('a tombstone keeps no name and is never listed', async () => {
    const repo = await make();
    const file = newFile({ name: 'Personal file.pdf' });
    await repo.insertPending(file, 1000);
    await repo.markReady('acme', file.id, 'e', new Date());
    await repo.retire('acme', file.id, new Date());
    expect(await repo.get('acme', file.id)).toMatchObject({ status: 'cancelled', name: '(erased)' });
    expect(await repo.list('acme', { limit: 10 })).toEqual([]);
    expect(await repo.markReady('acme', file.id, 'x', new Date())).toBeUndefined();
  });

  test('lists ready, undeleted files newest first, a page at a time', async () => {
    const repo = await make();
    const base = Date.now() - 60_000;
    const files = Array.from({ length: 5 }, (_, i) => newFile({ createdAt: new Date(base + i * 1000) }));
    const same = [newFile({ createdAt: new Date(base + 10_000) }), newFile({ createdAt: new Date(base + 10_000) })];
    const bobs = newFile({ owner: 'bob' });
    const pending = newFile();
    for (const f of [...files, ...same, bobs, pending]) await repo.insertPending(f, 100_000);
    for (const f of [...files, ...same, bobs]) await repo.markReady('acme', f.id, 'e', new Date());
    const expected = [...[...same].sort((a, b) => (a.id < b.id ? 1 : -1)), ...[...files].reverse()].map((f) => f.id);
    const seen: string[] = [];
    let after: { createdAt: Date; id: string } | undefined;
    for (;;) {
      const page = await repo.list('acme', { owner: 'alice', limit: 3, ...(after === undefined ? {} : { after }) });
      seen.push(...page.map((f) => f.id));
      const last = page.at(-1);
      if (page.length < 3 || last === undefined) break;
      after = { createdAt: last.createdAt, id: last.id };
    }
    expect(seen).toEqual(expected);
    expect(await repo.list('acme', { limit: 100 })).toHaveLength(8);
    await repo.softDelete('acme', files[0]?.id ?? '', new Date());
    expect(await repo.list('acme', { owner: 'alice', limit: 100 })).toHaveLength(6);
    expect(await repo.listByOwner('acme', 'alice')).toHaveLength(8);
  });

  test('finds stale pending files, long-deleted files and due tombstones for the sweeper', async () => {
    const repo = await make();
    const stale = newFile({ createdAt: new Date(Date.now() - 3600_000) });
    const fresh = newFile();
    const deleted = newFile();
    const tomb = newFile();
    for (const f of [stale, fresh, deleted, tomb]) await repo.insertPending(f, 10_000);
    await repo.markReady('acme', deleted.id, 'e', new Date());
    await repo.softDelete('acme', deleted.id, new Date(Date.now() - 7200_000));
    await repo.extendSigned('acme', tomb.id, later(60_000));
    await repo.retire('acme', tomb.id, new Date());
    const cutoff = new Date(Date.now() - 60_000);
    expect((await repo.stalePending(cutoff, 10)).map((f) => f.id)).toEqual([stale.id]);
    expect((await repo.deletedBefore(cutoff, 10)).map((f) => f.id)).toEqual([deleted.id]);
    expect(await repo.tombstonesDue(new Date(), 10)).toEqual([]);
    expect((await repo.tombstonesDue(later(120_000), 10)).map((f) => f.id)).toEqual([tomb.id]);
  });
});

describe('the Postgres schema', () => {
  test('refuses bad segments, names, sizes and states, and a ready file without checksum', async () => {
    const db = new PGlite();
    await migrate(db);
    const insert = (tenant: string, owner: string, name: string, size: number, status = 'pending') =>
      db.query('INSERT INTO files (id, tenant, owner, object_key, upload_key, name, size, content_type, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
        newFileId(),
        tenant,
        owner,
        newFileId(),
        newFileId(),
        name,
        size,
        'x/y',
        status,
      ]);
    await insert('acme', 'alice', 'a', 1);
    await insert('acme', 'alice', 'a', 1, 'cancelled');
    const bad: [string, string, string, number, string][] = [
      ['../x', 'alice', 'a', 1, 'pending'],
      ['acme', 'a/b', 'a', 1, 'pending'],
      ['acme', 'alice', '', 1, 'pending'],
      ['acme', 'alice', 'a', -1, 'pending'],
      ['acme', 'alice', 'a', 1, 'deleted'],
      ['acme', 'alice', 'a', 1, 'ready'],
    ];
    for (const [tenant, owner, name, size, status] of bad) {
      await expect(insert(tenant, owner, name, size, status)).rejects.toThrow();
    }
  });
});
