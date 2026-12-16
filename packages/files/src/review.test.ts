/** Regressions from the blind review of the first version: each was reproduced before the fix. */
import { afterEach, describe, expect, test } from 'bun:test';
import { typeAllowed } from './client.ts';
import { checkConfig, DEFAULT_LIMITS, filesConfigFromEnv } from './config.ts';
import { FilesError } from './errors.ts';
import { cleanName } from './keys.ts';
import { memoryFileRepository, type FileRepository } from './repository.ts';
import type { FilesService } from './service.ts';
import type { ObjectStore } from './storage.ts';
import { alice, bob, bytes, MiB, send, setup } from './test-setup.ts';

let stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(stops.map((stop) => stop()));
  stops = [];
});

function harness(options: Parameters<typeof setup>[0] = {}) {
  const h = setup(options);
  stops.push(h.fake.stop);
  return h;
}

describe('verified bytes cannot be swapped', () => {
  test('a single-PUT URL reused after complete does not change the file', async () => {
    const h = harness();
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 8, type: 'application/pdf' });
    const presigned = await h.service.sign(alice, { method: 'PUT', key });
    expect((await send(presigned, 'PUT', bytes(8, 1))).status).toBe(200);
    await h.service.complete(alice, file.id);
    const checksum = h.events[0]?.file.checksum;

    // The same URL, still valid, with other bytes of the same size and type.
    await send(presigned, 'PUT', bytes(8, 2));

    const body = new Uint8Array(await (await fetch((await h.service.download(alice, file.id)).url)).arrayBuffer());
    expect([...body]).toEqual([...bytes(8, 1)]);
    expect((await h.repository.get('acme', file.id))?.checksum).toBe(checksum ?? '');
  });
});

describe('no bytes outside the quota', () => {
  test('start, sign, cancel, PUT: the bytes count until the URL expired, then the sweep removes them', async () => {
    let clock = Date.now();
    const h = harness({ now: () => new Date(clock), fake: { now: () => clock } });
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 1000, type: 'application/pdf' });
    const presigned = await h.service.sign(alice, { method: 'PUT', key });
    await h.service.cancel(alice, file.id);
    expect((await send(presigned, 'PUT', bytes(1000))).status).toBe(200);
    expect(await h.repository.usedBytes('acme')).toBe(1000);

    await h.service.sweep({ retentionSeconds: 3600 });
    expect(await h.repository.usedBytes('acme')).toBe(1000);
    clock += 301_000;
    await h.service.sweep({ retentionSeconds: 3600 });
    expect(h.fake.objects.size).toBe(0);
    expect(await h.repository.usedBytes('acme')).toBe(0);
  });
});

describe('scriptable types', () => {
  test.each(['application/rss+xml', 'application/atom+xml', 'application/xslt+xml', 'application/mathml+xml', 'application/x-javascript', 'application/xml-dtd'])('a family never admits %p', (type) => {
    expect(typeAllowed(type, ['application/*'])).toBe(false);
  });

  test.each(['text/xsl', 'text/xml-external-parsed-entity', 'text/x-javascript', 'text/html'])('a family never admits %p', (type) => {
    expect(typeAllowed(type, ['text/*'])).toBe(false);
  });

  test('the inline list takes exact, non-scriptable types only', () => {
    const config = filesConfigFromEnv({ FILES_S3_REGION: 'r', FILES_S3_BUCKET: 'b', FILES_S3_ACCESS_KEY_ID: 'i', FILES_S3_SECRET_ACCESS_KEY: 's', FILES_TENANT_QUOTA_BYTES: '1' });
    expect(() => checkConfig({ ...config, limits: { ...DEFAULT_LIMITS, inlineTypes: ['image/*'] } })).toThrow();
    expect(() => checkConfig({ ...config, limits: { ...DEFAULT_LIMITS, inlineTypes: ['application/rss+xml'] } })).toThrow();
  });
});

async function refused(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FilesError) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('cancelled and erased files', () => {
  test('no URL is signed for a cancelled upload', async () => {
    const h = harness();
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 10, type: 'application/pdf' });
    await h.service.cancel(alice, file.id);
    expect(await refused(h.service.sign(alice, { method: 'PUT', key }))).toBe('not_found');
  });

  test('a failed verification leaves a tombstone while the URL is valid', async () => {
    let clock = Date.now();
    const h = harness({ now: () => new Date(clock), fake: { now: () => clock } });
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 10, type: 'application/pdf' });
    const presigned = await h.service.sign(alice, { method: 'PUT', key });
    h.fake.objects.set(key, { body: bytes(9), type: 'application/pdf', etag: '"x"' });
    expect(await refused(h.service.complete(alice, file.id))).toBe('verification_failed');
    expect((await send(presigned, 'PUT', bytes(10))).status).toBe(200);
    expect(await h.repository.usedBytes('acme')).toBe(10);
    clock += 301_000;
    expect(await h.service.sweep({ retentionSeconds: 3600 })).toMatchObject({ tombstones: 1 });
    expect(h.fake.objects.size).toBe(0);
    expect(await h.repository.usedBytes('acme')).toBe(0);
  });

  test('a ready file counts twice until its incoming key can no longer be written', async () => {
    let clock = Date.now();
    const h = harness({ now: () => new Date(clock), fake: { now: () => clock } });
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 10, type: 'application/pdf' });
    const presigned = await h.service.sign(alice, { method: 'PUT', key });
    await send(presigned, 'PUT', bytes(10));
    await h.service.complete(alice, file.id);
    await send(presigned, 'PUT', bytes(10, 9));
    expect(await h.repository.usedBytes('acme')).toBe(20);
    clock += 301_000;
    expect(await h.service.sweep({ retentionSeconds: 3600 })).toMatchObject({ leftovers: 1 });
    expect([...h.fake.objects.keys()]).toEqual([`files/tenants/acme/owners/alice/${file.id}`]);
    expect(await h.repository.usedBytes('acme')).toBe(10);
  });
});

describe('complete after an interruption', () => {
  test('a retry after the copy went through still makes the file ready', async () => {
    const h = harness();
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 3, type: 'application/pdf' });
    await send(await h.service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(3));
    // As if the server stopped after the copy, before marking the file ready.
    await h.store.copy(key, `files/tenants/acme/owners/alice/${file.id}`);
    await h.store.deleteObject(key);
    expect((await h.service.complete(alice, file.id)).status).toBe('ready');
  });
});

describe('smaller findings', () => {
  test('remove asks the hook also for a file that is already deleted', async () => {
    const h = harness();
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 3, type: 'application/pdf' });
    await send(await h.service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(3));
    await h.service.complete(alice, file.id);
    await h.service.remove(alice, file.id);
    expect(await refused(h.service.remove(bob, file.id))).toBe('forbidden');
  });

  test('two racing multipart uploads: only one gets part URLs', async () => {
    const h = harness();
    const { key } = await h.service.start(alice, { name: 'v.mp4', size: 12 * MiB, type: 'video/mp4' });
    const results = await Promise.allSettled([
      h.service.sign(alice, { method: 'PUT', key, uploadId: 'one', partNumber: 1 }),
      h.service.sign(alice, { method: 'PUT', key, uploadId: 'two', partNumber: 1 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  test('a name with a lone surrogate is stored well-formed and downloads', async () => {
    expect(cleanName('\ud800.pdf')).toBe('\ufffd.pdf');
    expect(cleanName('a\udc00b.pdf')).toBe('a\ufffdb.pdf');
    expect(cleanName('😀.pdf')).toBe('😀.pdf');
    const h = harness();
    const { file, key } = await h.service.start(alice, { name: '\ud800.pdf', size: 3, type: 'application/pdf' });
    await send(await h.service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(3));
    await h.service.complete(alice, file.id);
    expect((await fetch((await h.service.download(alice, file.id)).url)).status).toBe(200);
  });

  test('deletePrefix works when called detached from the store', async () => {
    const h = harness();
    h.fake.objects.set('files/tenants/acme/owners/alice/x', { body: bytes(1), type: 'x/y', etag: '"e"' });
    const { deletePrefix } = h.store;
    expect(await deletePrefix('files/tenants/acme/owners/alice/')).toBe(1);
  });

  test('lists page by page', async () => {
    const h = harness();
    for (let i = 0; i < 5; i++) {
      const { file, key } = await h.service.start(alice, { name: `${i}.pdf`, size: 1, type: 'application/pdf' });
      await send(await h.service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(1));
      await h.service.complete(alice, file.id);
    }
    const first = await h.service.list(alice, { owner: 'alice', limit: 2 });
    const second = await h.service.list(alice, { owner: 'alice', limit: 2, cursor: first.next ?? '' });
    const third = await h.service.list(alice, { owner: 'alice', limit: 2, cursor: second.next ?? '' });
    expect([first, second, third].map((p) => p.files.length)).toEqual([2, 2, 1]);
    expect(third.next).toBeNull();
    expect(new Set([...first.files, ...second.files, ...third.files].map((f) => f.id)).size).toBe(5);
    expect(await refused(h.service.list(alice, { owner: 'alice', limit: 0 }))).toBe('invalid');
    expect(await refused(h.service.list(alice, { owner: 'alice', limit: 501 }))).toBe('invalid');
    expect(await refused(h.service.list(alice, { owner: 'alice', cursor: 'bad' }))).toBe('invalid');
  });
});

describe('second review', () => {
  test('two racing completes: one copies and verifies, one event, the final bytes match the checksum', async () => {
    // The interleaving of the review: A copies v1 and reaches markReady; the still-valid PUT URL
    // writes v2 to incoming; B reads the file while it is still pending; then A marks it ready.
    const inner = memoryFileRepository();
    let service: FilesService | undefined;
    let presigned: { url: string; headers: Readonly<Record<string, string>> } | undefined;
    let fileId = '';
    let gets = 0;
    let secondGet: () => void = () => {};
    const bRead = new Promise<void>((resolve) => {
      secondGet = resolve;
    });
    let b: Promise<unknown> | undefined;
    const repository: FileRepository = {
      ...inner,
      get: async (tenant, id) => {
        const row = await inner.get(tenant, id);
        if (++gets === 2) secondGet();
        return row;
      },
      markReady: async (...args: Parameters<FileRepository['markReady']>) => {
        if (b === undefined && presigned !== undefined && service !== undefined) {
          await send(presigned, 'PUT', bytes(8, 2));
          b = service.complete(alice, fileId).catch((error: unknown) => error);
          await bRead;
        }
        return inner.markReady(...args);
      },
    };
    const h = harness({ repository });
    service = h.service;
    const started = await h.service.start(alice, { name: 'a.pdf', size: 8, type: 'application/pdf' });
    fileId = started.file.id;
    presigned = await h.service.sign(alice, { method: 'PUT', key: started.key });
    await send(presigned, 'PUT', bytes(8, 1));

    await h.service.complete(alice, fileId);
    await b;

    const finalKey = `files/tenants/acme/owners/alice/${fileId}`;
    expect([...(h.fake.objects.get(finalKey)?.body ?? [])]).toEqual([...bytes(8, 1)]);
    expect((await inner.get('acme', fileId))?.checksum).toBe((h.fake.objects.get(finalKey)?.etag ?? '').replace(/"/g, ''));
    expect(h.events.filter((e) => e.type === 'file.uploaded')).toHaveLength(1);
  });

  test('a cancel that read the file before a complete finished refuses instead of silently erasing it', async () => {
    const inner = memoryFileRepository();
    let service: FilesService | undefined;
    let fileId = '';
    const repository: FileRepository = {
      ...inner,
      retire: async (...args: Parameters<FileRepository['retire']>) => {
        // The complete finishes between the cancel's read and its write.
        if (service !== undefined && (await inner.get('acme', fileId))?.status === 'pending') await service.complete(alice, fileId);
        return inner.retire(...args);
      },
    };
    const h = harness({ repository });
    service = h.service;
    const started = await h.service.start(alice, { name: 'a.pdf', size: 3, type: 'application/pdf' });
    fileId = started.file.id;
    await send(await h.service.sign(alice, { method: 'PUT', key: started.key }), 'PUT', bytes(3));
    expect(await refused(h.service.cancel(alice, fileId))).toBe('conflict');
    expect((await inner.get('acme', fileId))?.status).toBe('ready');
    expect(h.fake.objects.has(`files/tenants/acme/owners/alice/${fileId}`)).toBe(true);
  });

  test.each([
    ['multipart/x-mixed-replace', 'multipart/*'],
    ['multipart/related', 'multipart/*'],
    ['message/rfc822', 'message/*'],
  ])('a family never admits %p', (type, family) => {
    expect(typeAllowed(type, [family])).toBe(false);
  });

  test('the fake S3 refuses unsigned x-amz-* headers on a presigned request, as AWS does', async () => {
    const h = harness();
    const { key } = await h.service.start(alice, { name: 'a.pdf', size: 3, type: 'application/pdf' });
    const presigned = await h.service.sign(alice, { method: 'PUT', key });
    const response = await send(presigned, 'PUT', bytes(3), { 'x-amz-acl': 'public-read' });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('not signed');
    expect((await send(presigned, 'PUT', bytes(3), { 'x-amz-copy-source': 'test-bucket/other' })).status).toBe(403);
  });

  test('remove on a pending file cancels it, without a file.deleted event', async () => {
    const h = harness();
    const { file } = await h.service.start(alice, { name: 'a.pdf', size: 3, type: 'application/pdf' });
    await h.service.remove(alice, file.id);
    expect(h.events).toEqual([]);
    expect(await h.repository.get('acme', file.id)).toBeUndefined();
    expect(await h.repository.usedBytes('acme')).toBe(0);
  });

  test('lists in the order files became ready, so a late upload never hides behind a cursor', async () => {
    let clock = Date.now();
    const h = harness({ now: () => new Date(clock) });
    const early = await h.service.start(alice, { name: 'early.pdf', size: 1, type: 'application/pdf' });
    clock += 1000;
    const late = await h.service.start(alice, { name: 'late.pdf', size: 1, type: 'application/pdf' });
    for (const f of [late, early]) {
      clock += 1000;
      await send(await h.service.sign(alice, { method: 'PUT', key: f.key }), 'PUT', bytes(1));
      await h.service.complete(alice, f.file.id);
    }
    expect((await h.service.list(alice, { owner: 'alice' })).files.map((f) => f.name)).toEqual(['early.pdf', 'late.pdf']);
  });
});

describe('third review', () => {
  test('a transient store error during complete gives the lease back, so a retry succeeds at once', async () => {
    let failures = 1;
    const fake = harness();
    const store: ObjectStore = {
      ...fake.store,
      copy: async (from, to, ifMatch) => {
        if (failures-- > 0) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        return fake.store.copy(from, to, ifMatch);
      },
    };
    const h = harness({ store });
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 3, type: 'application/pdf' });
    await send(await h.service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(3));
    await expect(h.service.complete(alice, file.id)).rejects.toThrow('socket hang up');
    expect((await h.service.complete(alice, file.id)).status).toBe('ready');
    expect(h.events.map((e) => e.type)).toEqual(['file.uploaded']);
  });

  test('a holder that stalled past its lease cannot overwrite the file another complete verified', async () => {
    let clock = Date.now();
    let service: FilesService | undefined;
    let presigned: { url: string; headers: Readonly<Record<string, string>> } | undefined;
    let fileId = '';
    let stalled = false;
    const base = harness();
    const store: ObjectStore = {
      ...base.store,
      copy: async (from, to, ifMatch) => {
        if (!stalled && service !== undefined && presigned !== undefined) {
          stalled = true;
          // A stalls; its lease runs out; B takes over and finishes; the old URL writes v2 to incoming.
          clock += 16 * 60_000;
          await service.complete(alice, fileId);
          await send(presigned, 'PUT', bytes(8, 2));
        }
        return base.store.copy(from, to, ifMatch);
      },
    };
    const h = harness({ store, now: () => new Date(clock) });
    service = h.service;
    const started = await h.service.start(alice, { name: 'a.pdf', size: 8, type: 'application/pdf' });
    fileId = started.file.id;
    presigned = await h.service.sign(alice, { method: 'PUT', key: started.key });
    await send(presigned, 'PUT', bytes(8, 1));
    // A answers with the ready file B verified, or a conflict; never by overwriting it.
    await h.service.complete(alice, fileId).catch(() => undefined);
    const finalKey = `files/tenants/acme/owners/alice/${fileId}`;
    expect([...(base.fake.objects.get(finalKey)?.body ?? [])]).toEqual([...bytes(8, 1)]);
    expect((await h.repository.get('acme', fileId))?.checksum).toBe((base.fake.objects.get(finalKey)?.etag ?? '').replace(/"/g, ''));
    expect(h.events.filter((e) => e.type === 'file.uploaded')).toHaveLength(1);
  });

  test('remove that loses to a cancel emits nothing', async () => {
    const inner = memoryFileRepository();
    let service: FilesService | undefined;
    let fileId = '';
    let raced = false;
    const repository: FileRepository = {
      ...inner,
      retire: async (...args: Parameters<FileRepository['retire']>) => {
        if (!raced && service !== undefined) {
          raced = true;
          await service.cancel(alice, fileId);
        }
        return inner.retire(...args);
      },
    };
    const h = harness({ repository });
    service = h.service;
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 3, type: 'application/pdf' });
    fileId = file.id;
    await h.service.sign(alice, { method: 'PUT', key });
    await h.service.remove(alice, file.id).catch(() => undefined);
    expect(h.events).toEqual([]);
  });

  test('remove that loses to an erase emits no file.deleted after file.erased', async () => {
    const inner = memoryFileRepository();
    let service: FilesService | undefined;
    let fileId = '';
    let raced = false;
    const repository: FileRepository = {
      ...inner,
      softDelete: async (...args: Parameters<FileRepository['softDelete']>) => {
        if (!raced && service !== undefined) {
          raced = true;
          await service.erase(alice, fileId);
        }
        return inner.softDelete(...args);
      },
    };
    const h = harness({ repository });
    service = h.service;
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 3, type: 'application/pdf' });
    fileId = file.id;
    await send(await h.service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(3));
    await h.service.complete(alice, file.id);
    await h.service.remove(alice, file.id).catch(() => undefined);
    expect(h.events.map((e) => e.type)).toEqual(['file.uploaded', 'file.erased']);
  });

  test('a complete whose file was cancelled meanwhile answers not found, not "nothing uploaded"', async () => {
    let service: FilesService | undefined;
    let fileId = '';
    let heads = 0;
    const base = harness();
    const store: ObjectStore = {
      ...base.store,
      head: async (key) => {
        // The cancel lands after the copy, before the copy is checked.
        if (++heads === 2 && service !== undefined) await service.cancel(alice, fileId);
        return base.store.head(key);
      },
    };
    const h = harness({ store });
    service = h.service;
    const { file, key } = await h.service.start(alice, { name: 'a.pdf', size: 3, type: 'application/pdf' });
    fileId = file.id;
    await send(await h.service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(3));
    expect(await refused(h.service.complete(alice, file.id))).toBe('not_found');
  });
});
