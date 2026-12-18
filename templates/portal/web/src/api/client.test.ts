import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_RETRY_AFTER_MS, RETRIES, TIMEOUT_MS, actionKey, createClient, url, type ClientDeps } from '@/api/client';
import type { Guard } from '@/api/guards';
import { ROUTES } from '@/api/routes';
import { fakeClock, fakeFetch, json, text, type FakeFetch, type Step } from '../../test/fake-http';

const FIXTURES = join(import.meta.dir, '../../../fixtures/api/v1/default');
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
function typed<T>(guard: Guard<T>, name: string): T {
  const value = fixture(name);
  if (!guard(value)) throw new Error(`${name}.json does not pass its guard`);
  return value;
}
const SESSION = typed(ROUTES.session.answer, 'session');
const GLANCE = typed(ROUTES.glance.answer, 'glance');
const ERROR = fixture('error');

function setup(steps: Step[], deps: Partial<ClientDeps> = {}) {
  const time = fakeClock();
  const http: FakeFetch = fakeFetch(...steps);
  const client = createClient({ fetch: http.fetch, clock: time.clock, random: () => 0.5, build: 'b1', ...deps });
  return { client, http, time };
}

describe('a successful request', () => {
  test('answers the guarded value and its ETag, with the read headers only', async () => {
    const { client, http, time } = setup([json(200, GLANCE, { etag: '"b1.u.7"', 'lf-build': 'b1' })]);
    const result = await time.settle(client.request('glance'));
    expect(result).toEqual({ ok: true, value: GLANCE, etag: '"b1.u.7"', notModified: false });
    const [call] = http.calls;
    expect(call?.url).toBe('/api/v1/glance');
    expect(call?.init).toMatchObject({
      method: 'GET',
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
    });
    expect(call?.init.body).toBeUndefined();
    expect([...(call?.headers.keys() ?? [])]).toEqual(['accept']);
    expect(time.pending()).toBe(0);
  });

  test('an answer without an ETag has etag null', async () => {
    const { client, time } = setup([json(200, SESSION)]);
    const result = await time.settle(client.request('session'));
    expect(result.ok && result.etag).toBeNull();
  });

  test('fills path parameters and the query, encoded, without absent fields', async () => {
    const { client, http, time } = setup([json(200, fixture('deployments'))]);
    await time.settle(client.request('deployments', { params: { id: 'a/b c' }, query: { env: 'prod', limit: 20 } }));
    expect(http.calls[0]?.url).toBe('/api/v1/projects/a%2Fb%20c/deployments?env=prod&limit=20');
    expect(url('/api/v1/offen', undefined, { after: undefined })).toBe('/api/v1/offen');
  });
});

describe('conditional requests', () => {
  test('sends If-None-Match and answers 304 with the cached value itself', async () => {
    const cached = { value: GLANCE, etag: '"b1.u.7"' };
    const { client, http, time } = setup([new Response(null, { status: 304, headers: { etag: '"b1.u.7"' } })]);
    const result = await time.settle(client.request('glance', { cached }));
    expect(http.calls[0]?.headers.get('if-none-match')).toBe('"b1.u.7"');
    expect(result.ok && result.value).toBe(cached.value);
    expect(result).toMatchObject({ ok: true, etag: '"b1.u.7"', notModified: true });
  });

  test('a changed answer replaces the cached one', async () => {
    const changed = { ...(GLANCE), tasks: { due: 9, overdue: 0 } };
    const { client, time } = setup([json(200, changed, { etag: '"b1.u.8"' })]);
    const result = await time.settle(client.request('glance', { cached: { value: GLANCE, etag: '"b1.u.7"' } }));
    expect(result).toEqual({ ok: true, value: changed, etag: '"b1.u.8"', notModified: false });
  });

  test('a 304 nobody asked for is an error, not an empty value', async () => {
    const { client, time } = setup([new Response(null, { status: 304 })]);
    const result = await time.settle(client.request('glance'));
    expect(result).toMatchObject({ ok: false, status: 304 });
  });
});

describe('writes', () => {
  test('carry the CSRF header, a JSON body, and the action key', async () => {
    const { client, http, time } = setup([json(200, fixture('chat.send'))]);
    const key = actionKey();
    await time.settle(client.request('chat.send', { params: { id: 'general' }, body: { text: 'Hallo' }, key }));
    const [call] = http.calls;
    expect(call?.url).toBe('/api/v1/chat/channels/general/messages');
    expect(call?.init.method).toBe('POST');
    expect(call?.init.body).toBe('{"text":"Hallo"}');
    expect(call?.headers.get('x-lf-csrf')).toBe('1');
    expect(call?.headers.get('content-type')).toBe('application/json');
    expect(call?.headers.get('idempotency-key')).toBe(key);
  });

  test('an unkeyed write carries the CSRF header but no key', async () => {
    const { client, http, time } = setup([json(200, fixture('auth.logout'))]);
    await time.settle(client.request('auth.logout'));
    expect(http.calls[0]?.headers.get('x-lf-csrf')).toBe('1');
    expect(http.calls[0]?.headers.get('idempotency-key')).toBeNull();
  });

  test('each user action gets a key of its own', () => {
    expect(actionKey()).not.toBe(actionKey());
    expect(actionKey()).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('errors', () => {
  test('an error envelope gives its code, message, request id and fields', async () => {
    const invalid = { error: { code: 'invalid', message: 'bad', fields: { text: 'leer' }, requestId: 'r-1' } };
    const { client, time } = setup([json(400, invalid)]);
    const result = await time.settle(client.request('session'));
    expect(result).toEqual({
      ok: false,
      status: 400,
      error: { code: 'invalid', message: 'bad', requestId: 'r-1', fields: { text: 'leer' }, retryAfterMs: null },
    });
  });

  test('a body that is not the envelope falls back to the status and the request id header', async () => {
    const { client, time } = setup([text(403, '<h1>nein</h1>', { 'lf-request-id': 'r-2' })]);
    const result = await time.settle(client.request('session'));
    expect(result).toMatchObject({ ok: false, status: 403, error: { code: 'forbidden', requestId: 'r-2' } });
  });

  test('a 2xx body its guard refuses is malformed, and not retried', async () => {
    const { client, http, time } = setup([json(200, { ...SESSION, roles: ['root'] })]);
    const result = await time.settle(client.request('session'));
    expect(result).toMatchObject({ ok: false, status: 200, error: { code: 'malformed' } });
    expect(http.calls).toHaveLength(1);
  });

  test('a 2xx body that is not JSON is malformed', async () => {
    const { client, time } = setup([text(200, 'oops')]);
    const result = await time.settle(client.request('session'));
    expect(result).toMatchObject({ ok: false, error: { code: 'malformed' } });
  });
});

describe('events', () => {
  test('a 401 raises session-expired once, for any number of them', async () => {
    const { client, http, time } = setup([json(401, ERROR)]);
    let raised = 0;
    client.onSessionExpired(() => (raised += 1));
    const first = await time.settle(client.request('session'));
    await time.settle(client.request('glance'));
    expect(first).toMatchObject({ ok: false, status: 401, error: { code: 'unauthenticated' } });
    expect(raised).toBe(1);
    expect(http.calls).toHaveLength(2);
  });

  test('an Lf-Build other than the bundle’s raises new-build once per build', async () => {
    const { client, time } = setup([
      json(200, SESSION, { 'lf-build': 'b1' }),
      json(200, SESSION, { 'lf-build': 'b2' }),
      json(200, SESSION, { 'lf-build': 'b2' }),
      json(503, ERROR, { 'lf-build': 'b3' }),
    ]);
    const seen: string[] = [];
    const stop = client.onNewBuild((build) => seen.push(build));
    for (let i = 0; i < 3; i += 1) await time.settle(client.request('session'));
    expect(seen).toEqual(['b2']);
    stop();
    await time.settle(client.request('session'));
    expect(seen).toEqual(['b2']);
  });

  test('a listener that throws fails no request', async () => {
    const { client, http, time } = setup([json(401, ERROR, { 'lf-build': 'b2' })]);
    const thrown: unknown[] = [];
    const original = globalThis.queueMicrotask;
    globalThis.queueMicrotask = (run) =>
      original(() => {
        try {
          run();
        } catch (error) {
          thrown.push(error);
        }
      });
    try {
      client.onSessionExpired(() => {
        throw new Error('listener');
      });
      client.onNewBuild(() => {
        throw new Error('listener');
      });
      const result = await time.settle(client.request('session'));
      expect(result).toMatchObject({ ok: false, status: 401, error: { code: 'unauthenticated' } });
      expect(http.calls).toHaveLength(1);
      expect(thrown).toHaveLength(2);
    } finally {
      globalThis.queueMicrotask = original;
    }
  });

  test('an unsubscribed listener hears nothing', async () => {
    const { client, time } = setup([json(401, ERROR)]);
    let raised = 0;
    client.onSessionExpired(() => (raised += 1))();
    await time.settle(client.request('session'));
    expect(raised).toBe(0);
  });
});

describe('retries', () => {
  test('a GET is retried on 503 after a full-jitter delay', async () => {
    const { client, http, time } = setup([json(503, ERROR), json(200, SESSION)]);
    const result = await time.settle(client.request('session'));
    expect(result.ok).toBe(true);
    expect(http.calls).toHaveLength(2);
    expect(time.elapsed()).toBe(150); // 0.5 · min(3000, 300 · 2^0)
  });

  test('gives up after two retries with the last failure', async () => {
    const { client, http, time } = setup([json(502, ERROR), json(504, ERROR), json(503, ERROR), json(200, SESSION)]);
    const result = await time.settle(client.request('session'));
    expect(http.calls).toHaveLength(RETRIES + 1);
    expect(result).toMatchObject({ ok: false, status: 503 });
    expect(time.elapsed()).toBe(150 + 300);
  });

  test.each([408, 429, 502, 503, 504])('retries status %d', async (status) => {
    const { client, http, time } = setup([json(status, ERROR), json(200, SESSION)]);
    expect((await time.settle(client.request('session'))).ok).toBe(true);
    expect(http.calls).toHaveLength(2);
  });

  test.each([400, 401, 403, 404, 405, 409, 410, 413, 422, 500])('never retries status %d', async (status) => {
    const { client, http, time } = setup([json(status, ERROR), json(200, SESSION)]);
    expect((await time.settle(client.request('session'))).ok).toBe(false);
    expect(http.calls).toHaveLength(1);
  });

  test('honours Retry-After in seconds when it is longer than the jitter', async () => {
    const { client, time } = setup([json(429, ERROR, { 'retry-after': '2' }), json(200, SESSION)]);
    expect((await time.settle(client.request('session'))).ok).toBe(true);
    expect(time.elapsed()).toBe(2000);
  });

  test('honours Retry-After as an HTTP date', async () => {
    const time = fakeClock();
    const at = new Date(time.clock.now() + 3000).toUTCString();
    const http = fakeFetch(json(503, ERROR, { 'retry-after': at }), json(200, SESSION));
    const client = createClient({ fetch: http.fetch, clock: time.clock, random: () => 0, build: 'b1' });
    expect((await time.settle(client.request('session'))).ok).toBe(true);
    expect(time.elapsed()).toBe(3000);
  });

  test('does not wait out a Retry-After over the limit, and reports it', async () => {
    const seconds = MAX_RETRY_AFTER_MS / 1000 + 1;
    const { client, http, time } = setup([json(503, ERROR, { 'retry-after': String(seconds) }), json(200, SESSION)]);
    const result = await time.settle(client.request('session'));
    expect(result).toMatchObject({ ok: false, status: 503, error: { retryAfterMs: seconds * 1000 } });
    expect(http.calls).toHaveLength(1);
  });

  test('a keyed write is retried with the same key', async () => {
    const { client, http, time } = setup(['network', json(200, fixture('offen.action'))]);
    const result = await time.settle(
      client.request('offen.action', { params: { id: 'i1' }, body: { action: 'done' }, key: 'k-1' }),
    );
    expect(result.ok).toBe(true);
    expect(http.calls.map((call) => call.headers.get('idempotency-key'))).toEqual(['k-1', 'k-1']);
  });

  test('a write without a key is never retried', async () => {
    const { client, http, time } = setup([json(503, ERROR), json(200, fixture('chat.read'))]);
    const result = await time.settle(client.request('chat.read', { params: { id: 'c' }, body: { seq: '5' } }));
    expect(result).toMatchObject({ ok: false, status: 503 });
    expect(http.calls).toHaveLength(1);
  });

  test('no answer at all is retried, then reported as network with status 0', async () => {
    const { client, http, time } = setup(['network']);
    const result = await time.settle(client.request('session'));
    expect(result).toMatchObject({ ok: false, status: 0, error: { code: 'network', requestId: null } });
    expect(http.calls).toHaveLength(RETRIES + 1);
  });
});

describe('time-out and abort', () => {
  test('an attempt is aborted after 10 s, then retried', async () => {
    const { client, http, time } = setup(['hang', json(200, SESSION)]);
    const result = await time.settle(client.request('session'));
    expect(result.ok).toBe(true);
    expect(http.calls[0]?.init.signal?.aborted).toBe(true);
    expect(time.elapsed()).toBe(TIMEOUT_MS + 150);
  });

  test('three time-outs report timeout with status 0', async () => {
    const { client, http, time } = setup(['hang']);
    const result = await time.settle(client.request('session'));
    expect(result).toMatchObject({ ok: false, status: 0, error: { code: 'timeout' } });
    expect(http.calls).toHaveLength(3);
  });

  test('the time-out covers reading the body', async () => {
    const stalled = (call: { init: RequestInit }): Response => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"user":'));
          call.init.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
        },
      });
      return new Response(body, { status: 200 });
    };
    const { client, time } = setup([stalled, json(200, SESSION)]);
    const result = await time.settle(client.request('session'));
    expect(result.ok).toBe(true);
    expect(time.elapsed()).toBe(TIMEOUT_MS + 150);
  });

  test('the caller aborts a request in flight, and nothing is retried', async () => {
    const { client, http, time } = setup(['hang']);
    const controller = new AbortController();
    const pending = client.request('session', { signal: controller.signal });
    controller.abort();
    const result = await time.settle(pending);
    expect(result).toMatchObject({ ok: false, status: 0, error: { code: 'aborted' } });
    expect(http.calls).toHaveLength(1);
    expect(time.pending()).toBe(0);
  });

  test('the caller aborts while a retry waits', async () => {
    const { client, http, time } = setup([json(503, ERROR, { 'retry-after': '3' }), json(200, SESSION)]);
    const controller = new AbortController();
    const pending = client.request('session', { signal: controller.signal });
    await new Promise((resolve) => setImmediate(resolve));
    for (let i = 0; i < 10 && time.pending() === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    const result = await time.settle(pending);
    expect(result).toMatchObject({ ok: false, error: { code: 'aborted' } });
    expect(http.calls).toHaveLength(1);
    expect(time.pending()).toBe(0);
  });

  test('an aborted signal sends nothing', async () => {
    const { client, http, time } = setup([json(200, SESSION)]);
    const result = await time.settle(client.request('session', { signal: AbortSignal.abort() }));
    expect(result).toMatchObject({ ok: false, error: { code: 'aborted' } });
    expect(http.calls).toHaveLength(0);
  });
});
