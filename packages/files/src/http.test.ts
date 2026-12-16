import { afterEach, describe, expect, test } from 'bun:test';
import type { Principal } from './authorize.ts';
import { createFilesClient, FilesApiError } from './client.ts';
import { createFilesHandler } from './http.ts';
import { alice, bytes, mallory, MiB, send, setup } from './test-setup.ts';

let stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(stops.map((stop) => stop()));
  stops = [];
});

/** The handler with a bearer token naming the principal, and a client that calls it without a network. */
function app() {
  const h = setup();
  stops.push(h.fake.stop);
  const sessions: Record<string, Principal> = { 'token-alice': alice, 'token-mallory': mallory };
  const errors: unknown[] = [];
  const handler = createFilesHandler({
    service: h.service,
    authenticate: (request) => sessions[(request.headers.get('authorization') ?? '').replace(/^Bearer /, '')],
    onError: (e) => errors.push(e),
  });
  const client = (token: string) =>
    createFilesClient({
      baseUrl: 'http://app.test/api/files',
      fetch: (url, init) => handler(new Request(url, init)),
      headers: () => ({ authorization: `Bearer ${token}` }),
    });
  return { ...h, handler, client, errors };
}

describe('files endpoints', () => {
  test('a whole upload through the client: start, sign, PUT, complete, list, download, delete', async () => {
    const { client } = app();
    const api = client('token-alice');
    expect((await api.limits()).allowedTypes).toContain('application/pdf');
    const { file, key } = await api.start({ name: 'Angebot.pdf', size: 5, type: 'application/pdf' });
    const presigned = await api.sign({ method: 'PUT', key, contentType: 'application/pdf' });
    expect(presigned.key).toBe(key);
    expect((await send(presigned, 'PUT', bytes(5))).status).toBe(200);
    expect((await api.complete(file.id)).status).toBe('ready');
    expect((await api.list({ owner: 'alice' })).files.map((f) => f.name)).toEqual(['Angebot.pdf']);
    expect((await fetch((await api.download(file.id)).url)).status).toBe(200);
    await api.remove(file.id);
    expect(await api.list({ owner: 'alice' })).toEqual({ files: [], next: null });
    await api.erase(file.id);
  });

  test('multipart through the client', async () => {
    const { client, fake } = app();
    const api = client('token-alice');
    const size = 9 * MiB;
    const { file, key } = await api.start({ name: 'v.mp4', size, type: 'video/mp4' });
    const created = await send(await api.sign({ method: 'POST', key }), 'POST');
    const uploadId = /<UploadId>([^<]+)</.exec(await created.text())?.[1] ?? '';
    const etags: string[] = [];
    for (const [n, length] of [[1, 5 * MiB], [2, 4 * MiB]] as const) {
      const response = await send(await api.sign({ method: 'PUT', key, uploadId, partNumber: n }), 'PUT', bytes(length));
      etags.push(response.headers.get('etag') ?? '');
    }
    const xml = `<CompleteMultipartUpload>${etags.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${e}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
    expect((await send(await api.sign({ method: 'POST', key, uploadId }), 'POST', xml)).status).toBe(200);
    expect((await api.complete(file.id)).size).toBe(size);
    expect(fake.objects.get(key)?.body.length).toBe(size);
  });

  test('refusals come back with status and code', async () => {
    const { client } = app();
    const api = client('token-alice');
    const error = async (promise: Promise<unknown>) => {
      try {
        await promise;
      } catch (e) {
        if (e instanceof FilesApiError) return [e.status, e.code];
      }
      return undefined;
    };
    expect(await error(client('nobody').list())).toEqual([401, 'unauthenticated']);
    expect(await error(api.list())).toEqual([403, 'forbidden']);
    expect(await error(api.start({ name: 'x.html', size: 1, type: 'text/html' }))).toEqual([415, 'type_not_allowed']);
    expect(await error(api.start({ name: 'x.pdf', size: 6 * 1024 * 1024 * MiB, type: 'application/pdf' }))).toEqual([413, 'too_large']);
    expect(await error(api.start({ name: 'x.pdf', size: 200 * MiB, type: 'application/pdf' }))).toEqual([413, 'quota_exceeded']);
    expect(await error(api.complete('not-a-uuid'))).toEqual([404, 'not_found']);
    expect(await error(api.sign({ method: 'PUT', key: 'files/tenants/acme/owners/alice/../../other/x' }))).toEqual([404, 'not_found']);
    const { file } = await api.start({ name: 'x.pdf', size: 1, type: 'application/pdf' });
    expect(await error(client('token-mallory').complete(file.id))).toEqual([404, 'not_found']);
  });

  test('JSON only, small bodies, unknown paths 404, no details on 500', async () => {
    const { handler, errors, service } = app();
    const call = (path: string, init: RequestInit = {}) =>
      handler(new Request(`http://app.test${path}`, { ...init, headers: { authorization: 'Bearer token-alice', ...(init.headers as Record<string, string>) } }));
    expect((await call('/api/files/uploads', { method: 'POST', body: 'name=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status).toBe(400);
    expect((await call('/api/files/uploads', { method: 'POST', body: 'x'.repeat(20_000), headers: { 'content-type': 'application/json' } })).status).toBe(400);
    // Without a Content-Length the cap holds while the body streams in.
    const stream = new ReadableStream({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('x'.repeat(8192)));
      },
    });
    expect((await call('/api/files/uploads', { method: 'POST', body: stream, headers: { 'content-type': 'application/json' } })).status).toBe(400);
    expect((await call('/api/files?limit=abc')).status).toBe(400);
    expect((await call('/api/files?owner=alice&cursor=nonsense')).status).toBe(400);
    expect((await call('/api/files/uploads', { method: 'POST', body: '[1]', headers: { 'content-type': 'application/json' } })).status).toBe(400);
    expect((await call('/api/files/nope/nope/nope')).status).toBe(404);
    expect((await call('/elsewhere')).status).toBe(404);
    expect((await call('/api/files/%E0%A4%A')).status).toBe(400);
    const ok = await call('/api/files/limits');
    expect(ok.headers.get('cache-control')).toBe('no-store');

    (service as { limits: () => unknown }).limits = () => {
      throw new Error('secret detail');
    };
    const broken = await call('/api/files/limits');
    expect(broken.status).toBe(500);
    expect(await broken.text()).not.toContain('secret');
    expect(errors).toHaveLength(1);
  });
});
