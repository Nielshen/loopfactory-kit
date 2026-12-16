/** Regressions from the blind review of the first version: each was reproduced before the fix. */
import { afterEach, describe, expect, test } from 'bun:test';
import { typeAllowed } from './client.ts';
import { checkConfig, DEFAULT_LIMITS, filesConfigFromEnv } from './config.ts';
import { FilesError } from './errors.ts';
import { cleanName } from './keys.ts';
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
