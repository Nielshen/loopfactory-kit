import { afterEach, describe, expect, test } from 'bun:test';
import type { AccessRequest } from './authorize.ts';
import { FilesError } from './errors.ts';
import { createFilesService } from './service.ts';
import { admin, alice, bob, bytes, completeXml, mallory, MiB, send, setup, testConfig } from './test-setup.ts';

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

async function refused(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FilesError) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('single upload (presigned PUT)', () => {
  test('start, PUT to the store, complete: the file is ready and an event goes out', async () => {
    const { service, fake, events } = harness();
    const { file, key } = await service.start(alice, { name: 'Foto.png', size: 1000, type: 'image/png' });
    expect(file.status).toBe('pending');
    expect(key).toBe(`files/tenants/acme/owners/alice/incoming/${file.id}`);

    const presigned = await service.sign(alice, { method: 'PUT', key, contentType: 'image/png' });
    expect(presigned.headers).toEqual({ 'content-type': 'image/png' });
    const url = new URL(presigned.url);
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(Number(url.searchParams.get('X-Amz-Expires'))).toBe(300);
    // The SDK's default checksum of an empty body must not be in the URL.
    expect(url.searchParams.has('x-amz-checksum-crc32')).toBe(false);

    expect((await send(presigned, 'PUT', bytes(1000))).status).toBe(200);
    const ready = await service.complete(alice, file.id);
    expect(ready.status).toBe('ready');
    // Copied to the final key, which no URL can write; the incoming object is gone.
    expect(fake.objects.has(key)).toBe(false);
    expect(fake.objects.get(`files/tenants/acme/owners/alice/${file.id}`)?.type).toBe('image/png');
    expect(events.map((e) => e.type)).toEqual(['file.uploaded']);
    expect(events[0]?.file.checksum).toMatch(/^[0-9a-f]{32}$/);
    expect((await service.list(alice, { owner: 'alice' })).files.map((f) => f.id)).toEqual([file.id]);
  });

  test('the store refuses another size or type than the signed one', async () => {
    const { service, fake } = harness();
    const { key } = await service.start(alice, { name: 'a.png', size: 1000, type: 'image/png' });
    const presigned = await service.sign(alice, { method: 'PUT', key });
    const larger = await send(presigned, 'PUT', bytes(5000));
    expect(larger.status).toBe(403);
    expect(await larger.text()).toContain('SignatureDoesNotMatch');
    expect((await send(presigned, 'PUT', bytes(1000), { 'content-type': 'text/html' })).status).toBe(403);
    expect(fake.objects.has(key)).toBe(false);
  });

  test('a presigned URL expires', async () => {
    let clock = Date.now();
    const { service } = harness({ fake: { now: () => clock } });
    const { key } = await service.start(alice, { name: 'a.png', size: 10, type: 'image/png' });
    const presigned = await service.sign(alice, { method: 'PUT', key });
    clock += 301_000;
    const response = await send(presigned, 'PUT', bytes(10));
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('Request has expired');
  });

  test('complete refuses an object that differs from the announcement and drops it', async () => {
    const { service, fake, repository, events } = harness();
    const { file, key } = await service.start(alice, { name: 'a.png', size: 1000, type: 'image/png' });
    // As if a store ignored the signed headers.
    fake.objects.set(key, { body: bytes(999), type: 'image/png', etag: '"x"' });
    expect(await refused(service.complete(alice, file.id))).toBe('verification_failed');
    expect(fake.objects.has(key)).toBe(false);
    expect(await repository.get('acme', file.id)).toBeUndefined();
    expect(events).toEqual([]);
  });

  test('complete before the bytes arrived is a conflict, and complete twice is harmless', async () => {
    const { service } = harness();
    const { file, key } = await service.start(alice, { name: 'a.png', size: 3, type: 'image/png' });
    expect(await refused(service.complete(alice, file.id))).toBe('conflict');
    await send(await service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(3));
    await service.complete(alice, file.id);
    expect((await service.complete(alice, file.id)).status).toBe('ready');
  });

  test('a ready file cannot be signed again, so it cannot be overwritten', async () => {
    const { service } = harness();
    const { file, key } = await service.start(alice, { name: 'a.png', size: 3, type: 'image/png' });
    await send(await service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(3));
    await service.complete(alice, file.id);
    expect(await refused(service.sign(alice, { method: 'PUT', key }))).toBe('conflict');
  });

  test('after the upload window, signing stops', async () => {
    let clock = Date.now();
    const { service } = harness({ now: () => new Date(clock) });
    const { key } = await service.start(alice, { name: 'a.png', size: 3, type: 'image/png' });
    clock += 24 * 3600_000 + 1;
    expect(await refused(service.sign(alice, { method: 'PUT', key }))).toBe('conflict');
  });

  test('a large file may not go up as one PUT, a small one not as multipart', async () => {
    const { service } = harness();
    const big = await service.start(alice, { name: 'v.mp4', size: 9 * MiB, type: 'video/mp4' });
    expect(await refused(service.sign(alice, { method: 'PUT', key: big.key }))).toBe('conflict');
    const small = await service.start(alice, { name: 'a.png', size: 3, type: 'image/png' });
    expect(await refused(service.sign(alice, { method: 'POST', key: small.key }))).toBe('conflict');
  });
});

describe('multipart upload', () => {
  const size = 12 * MiB + 123; // three parts of 5 MiB, 5 MiB and the rest

  async function uploadParts(h: ReturnType<typeof harness>, key: string, uploadId: string, data: Uint8Array<ArrayBuffer>) {
    const parts: { partNumber: number; etag: string }[] = [];
    for (let n = 1; n <= 3; n++) {
      const presigned = await h.service.sign(alice, { method: 'PUT', key, uploadId, partNumber: n });
      expect(new URL(presigned.url).searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
      const response = await send(presigned, 'PUT', data.slice((n - 1) * 5 * MiB, Math.min(size, n * 5 * MiB)));
      expect(response.status).toBe(200);
      parts.push({ partNumber: n, etag: response.headers.get('etag') ?? '' });
    }
    return parts;
  }

  test('create, parts, complete in the store, complete on the server', async () => {
    const h = harness();
    const { service, fake } = h;
    const { file, key } = await service.start(alice, { name: 'Film.mp4', size, type: 'video/mp4' });
    const create = await service.sign(alice, { method: 'POST', key });
    expect(create.headers).toEqual({ 'content-type': 'video/mp4' });
    const created = await send(create, 'POST');
    const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(await created.text())?.[1] ?? '';
    expect(uploadId).not.toBe('');

    const data = bytes(size, 3);
    const parts = await uploadParts(h, key, uploadId, data);
    const listed = await send(await service.sign(alice, { method: 'GET', key, uploadId }), 'GET');
    expect((await listed.text()).match(/<Part>/g)).toHaveLength(3);

    const done = await send(await service.sign(alice, { method: 'POST', key, uploadId }), 'POST', completeXml(parts), { 'content-type': 'application/xml' });
    expect(done.status).toBe(200);
    expect(fake.objects.get(key)?.body.length).toBe(size);
    expect(fake.objects.get(key)?.type).toBe('video/mp4');

    const ready = await service.complete(alice, file.id);
    expect(ready.status).toBe('ready');
    expect((await h.repository.get('acme', file.id))?.checksum).toMatch(/-3$/);
  });

  test('each part is signed for its exact length; parts past the last do not exist', async () => {
    const h = harness();
    const { key } = await h.service.start(alice, { name: 'Film.mp4', size, type: 'video/mp4' });
    const uploadId = /<UploadId>([^<]+)</.exec(await (await send(await h.service.sign(alice, { method: 'POST', key }), 'POST')).text())?.[1] ?? '';
    const last = await h.service.sign(alice, { method: 'PUT', key, uploadId, partNumber: 3 });
    expect((await send(last, 'PUT', bytes(5 * MiB))).status).toBe(403);
    expect((await send(last, 'PUT', bytes(2 * MiB + 123))).status).toBe(200);
    expect(await refused(h.service.sign(alice, { method: 'PUT', key, uploadId, partNumber: 4 }))).toBe('invalid');
    expect(await refused(h.service.sign(alice, { method: 'PUT', key, uploadId, partNumber: 0 }))).toBe('invalid');
    expect(await refused(h.service.sign(alice, { method: 'PUT', key, uploadId }))).toBe('invalid');
  });

  test('once a multipart upload runs, another upload id for the same file is refused', async () => {
    const h = harness();
    const { key } = await h.service.start(alice, { name: 'Film.mp4', size, type: 'video/mp4' });
    await h.service.sign(alice, { method: 'PUT', key, uploadId: 'first', partNumber: 1 });
    expect(await refused(h.service.sign(alice, { method: 'PUT', key, uploadId: 'second', partNumber: 1 }))).toBe('conflict');
  });

  test('cancel aborts the multipart upload in the store', async () => {
    const h = harness();
    const { file, key } = await h.service.start(alice, { name: 'Film.mp4', size, type: 'video/mp4' });
    const uploadId = /<UploadId>([^<]+)</.exec(await (await send(await h.service.sign(alice, { method: 'POST', key }), 'POST')).text())?.[1] ?? '';
    await send(await h.service.sign(alice, { method: 'PUT', key, uploadId, partNumber: 1 }), 'PUT', bytes(5 * MiB));
    expect(h.fake.uploads.size).toBe(1);
    await h.service.cancel(alice, file.id);
    expect(h.fake.uploads.size).toBe(0);
    // The part URLs it signed are still valid for a while; until then the bytes count.
    expect(await h.repository.usedBytes('acme')).toBe(size);
  });
});

describe('authorisation hook', () => {
  test('without a hook everything is denied, and nothing is signed', async () => {
    const h = harness();
    const denying = createFilesService({ config: testConfig(), store: h.store, repository: h.repository });
    expect(await refused(denying.start(alice, { name: 'a.png', size: 1, type: 'image/png' }))).toBe('forbidden');
    expect(await refused(denying.list(alice))).toBe('forbidden');
    expect(h.fake.log).toEqual([]);
  });

  test('only exactly true allows; an error denies', async () => {
    for (const answer of [false, 'yes', 1, undefined, null, {}]) {
      const h = harness({ authorize: () => answer as boolean });
      expect(await refused(h.service.start(alice, { name: 'a.png', size: 1, type: 'image/png' }))).toBe('forbidden');
    }
    const throwing = harness({
      authorize: () => {
        throw new Error('database down');
      },
    });
    expect(await refused(throwing.service.list(alice))).toBe('forbidden');
  });

  test('is asked before every presign, with the stored file and the tenant from the session', async () => {
    const asked: AccessRequest[] = [];
    const h = harness({
      authorize: (request) => {
        asked.push(request);
        return request.owner === request.principal.subject;
      },
    });
    const { file, key } = await h.service.start(alice, { name: 'a.png', size: 3, type: 'image/png' });
    await h.service.sign(alice, { method: 'PUT', key });
    expect(asked.map((r) => [r.action, r.tenant, r.owner, r.file?.id])).toEqual([
      ['upload', 'acme', 'alice', undefined],
      ['upload', 'acme', 'alice', file.id],
    ]);
    expect(asked[0]?.upload).toEqual({ name: 'a.png', size: 3, type: 'image/png' });
    // Bob is in the same tenant but the hook says no: no URL for him.
    expect(await refused(h.service.sign(bob, { method: 'PUT', key }))).toBe('forbidden');
    expect(await refused(h.service.start(bob, { name: 'a.png', size: 3, type: 'image/png', owner: 'alice' }))).toBe('forbidden');
  });

  test('another tenant finds nothing, whatever its roles', async () => {
    const h = harness();
    const { file, key } = await h.service.start(alice, { name: 'a.png', size: 3, type: 'image/png' });
    await send(await h.service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(3));
    await h.service.complete(alice, file.id);
    expect(await refused(h.service.sign(mallory, { method: 'PUT', key }))).toBe('not_found');
    expect(await refused(h.service.download(mallory, file.id))).toBe('not_found');
    expect(await refused(h.service.erase(mallory, file.id))).toBe('not_found');
    expect((await h.service.list(mallory)).files).toEqual([]);
  });

  test('an admin of the tenant may act for others; a member lists only their own', async () => {
    const h = harness();
    await h.service.start(admin, { name: 'a.png', size: 3, type: 'image/png', owner: 'alice' });
    expect(await refused(h.service.list(alice))).toBe('forbidden');
    expect(await h.service.list(alice, { owner: 'alice' })).toEqual({ files: [], next: null });
    expect(await h.service.list(admin)).toEqual({ files: [], next: null });
  });
});

describe('quota', () => {
  test('pending and ready files count; a file that does not fit is refused before any URL', async () => {
    const h = harness({ quotaBytes: () => 10 * MiB });
    await h.service.start(alice, { name: 'a.mp4', size: 6 * MiB, type: 'video/mp4' });
    expect(await refused(h.service.start(alice, { name: 'b.mp4', size: 5 * MiB, type: 'video/mp4' }))).toBe('quota_exceeded');
    await h.service.start(alice, { name: 'c.mp4', size: 4 * MiB, type: 'video/mp4' });
    expect(await h.repository.usedBytes('acme')).toBe(10 * MiB);
    // Another tenant has its own quota.
    await h.service.start({ ...mallory, subject: 'mallory' }, { name: 'd.mp4', size: 6 * MiB, type: 'video/mp4' });
  });

  test('uploads started at once cannot overshoot it', async () => {
    const h = harness({ quotaBytes: async () => 10 * MiB });
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => h.service.start(alice, { name: `${i}.png`, size: 3 * MiB, type: 'image/png' })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(await h.repository.usedBytes('acme')).toBe(9 * MiB);
  });

  test('without a hook, the configured quota applies', async () => {
    const h = harness({ config: testConfig({ tenantQuotaBytes: 0 }) });
    expect(await refused(h.service.start(alice, { name: 'a.png', size: 1, type: 'image/png' }))).toBe('quota_exceeded');
  });
});

describe('download and deletion', () => {
  async function readyFile(h: ReturnType<typeof harness>, name = 'Bericht Mai.pdf', type = 'application/pdf') {
    const { file, key } = await h.service.start(alice, { name, size: 4, type });
    await send(await h.service.sign(alice, { method: 'PUT', key }), 'PUT', bytes(4));
    await h.service.complete(alice, file.id);
    return { file, key };
  }

  test('a download URL is short-lived and saves the file under its name', async () => {
    const h = harness();
    const { file } = await readyFile(h);
    const link = await h.service.download(alice, file.id);
    expect(new URL(link.url).searchParams.get('X-Amz-Expires')).toBe('60');
    const response = await fetch(link.url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="Bericht Mai.pdf"; filename*=UTF-8''Bericht%20Mai.pdf`);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect((await response.arrayBuffer()).byteLength).toBe(4);
  });

  test('inline only for types that are safe to show', async () => {
    const h = harness();
    const pdf = await readyFile(h);
    expect(new URL((await h.service.download(alice, pdf.file.id, true)).url).searchParams.get('response-content-disposition')).toStartWith('inline;');
    const video = await readyFile(h, 'v.mp4', 'video/mp4');
    expect(new URL((await h.service.download(alice, video.file.id, true)).url).searchParams.get('response-content-disposition')).toStartWith('attachment;');
  });

  test('soft delete hides the file but keeps its bytes until the sweep', async () => {
    let clock = Date.now();
    const h = harness({ now: () => new Date(clock) });
    const { file, key } = await readyFile(h);
    await h.service.remove(alice, file.id);
    expect((await h.service.list(alice, { owner: 'alice' })).files).toEqual([]);
    expect(await refused(h.service.download(alice, file.id))).toBe('not_found');
    expect(h.fake.objects.has(`files/tenants/acme/owners/alice/${file.id}`)).toBe(true);
    expect(h.events.map((e) => e.type)).toEqual(['file.uploaded', 'file.deleted']);

    expect(await h.service.sweep({ retentionSeconds: 3600 })).toMatchObject({ stale: 0, purged: 0 });
    clock += 3601_000;
    expect(await h.service.sweep({ retentionSeconds: 3600 })).toMatchObject({ stale: 0, purged: 1 });
    expect(h.fake.objects.size).toBe(0);
    expect(key).toContain('/incoming/');
    expect(await h.repository.get('acme', file.id)).toBeUndefined();
    expect(h.events.at(-1)?.type).toBe('file.erased');
  });

  test('the sweep drops pending uploads older than the upload window', async () => {
    let clock = Date.now();
    const h = harness({ now: () => new Date(clock) });
    await h.service.start(alice, { name: 'a.png', size: 3, type: 'image/png' });
    clock += 24 * 3600_000 + 1000;
    expect(await h.service.sweep({ retentionSeconds: 3600 })).toMatchObject({ stale: 1, purged: 0 });
    expect(await h.repository.usedBytes('acme')).toBe(0);
  });

  test('erase deletes the bytes now and leaves a nameless tombstone only while its upload URL is valid', async () => {
    let clock = Date.now();
    const h = harness({ now: () => new Date(clock) });
    const { file } = await readyFile(h);
    await h.service.erase(alice, file.id);
    expect(h.fake.objects.size).toBe(0);
    expect(await h.repository.get('acme', file.id)).toMatchObject({ status: 'cancelled', name: '(erased)' });
    expect(await refused(h.service.download(alice, file.id))).toBe('not_found');
    clock += 301_000;
    expect(await h.service.sweep({ retentionSeconds: 3600 })).toMatchObject({ tombstones: 1 });
    expect(await h.repository.get('acme', file.id)).toBeUndefined();
  });

  test('erasing an owner (GDPR) removes every file, stray objects and open multipart uploads', async () => {
    const h = harness();
    await readyFile(h);
    const pending = await h.service.start(alice, { name: 'big.mp4', size: 12 * MiB, type: 'video/mp4' });
    await send(await h.service.sign(alice, { method: 'POST', key: pending.key }), 'POST');
    h.fake.objects.set('files/tenants/acme/owners/alice/stray', { body: bytes(1), type: 'x/y', etag: '"s"' });
    const bobs = await h.service.start(bob, { name: 'b.pdf', size: 2, type: 'application/pdf' });
    await send(await h.service.sign(bob, { method: 'PUT', key: bobs.key }), 'PUT', bytes(2));
    expect(await refused(h.service.eraseOwner(bob, 'alice'))).toBe('forbidden');

    expect(await h.service.eraseOwner(admin, 'alice')).toBe(2);
    expect([...h.fake.objects.keys()].filter((k) => k.includes('/owners/alice/'))).toEqual([]);
    expect(h.fake.uploads.size).toBe(0);
    // Only nameless tombstones stay, until their upload URLs expired.
    expect((await h.repository.listByOwner('acme', 'alice')).map((r) => [r.status, r.name])).toEqual([
      ['cancelled', '(erased)'],
      ['cancelled', '(erased)'],
    ]);
    // Bob's file is untouched.
    expect(h.fake.objects.has(bobs.key)).toBe(true);
    expect(await h.repository.get('acme', bobs.file.id)).toBeDefined();
  });

  test('a failing event hook does not undo the upload', async () => {
    const errors: unknown[] = [];
    const h = harness({
      onEvent: () => {
        throw new Error('bus down');
      },
      onEventError: (e) => errors.push(e),
    });
    const { file } = await readyFile(h);
    expect((await h.repository.get('acme', file.id))?.status).toBe('ready');
    expect(errors).toHaveLength(1);
  });
});
