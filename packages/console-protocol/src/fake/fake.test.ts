/**
 * The fake capabilities against a stub NATS server in this process (just
 * enough routing for one client and one responder), so the tests need no
 * nats-server. The portal's smoke test runs the fake against a real one
 * and the app on a local NATS server.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardReply } from '../guards.ts';
import { loadScenario } from '../scenarios.ts';
import { exportSubject, localSubject } from '../subjects.ts';
import type { OpId } from '../types.ts';
import { faultFor, parseFaults } from './faults.ts';
import { decodeHeaders, encodeHeaders, headerStatus, type NatsConnection, connectNats, Outbox } from './nats.ts';
import { accountsOf, type FakeCapabilities, shiftTimes, startFakeCapabilities } from './responder.ts';

/** A stub NATS server: CONNECT, PING, SUB, UNSUB, PUB, HPUB; `*` and `>` wildcards; 503 to a request nobody serves. */
function stubNats() {
  type Client = { write: (data: string | Uint8Array) => void };
  const subs: { client: Client; subject: string; sid: string }[] = [];
  const matches = (pattern: string, subject: string) => {
    const p = pattern.split('.');
    const s = subject.split('.');
    for (let i = 0; i < p.length; i++) {
      if (p[i] === '>') return s.length > i;
      if (p[i] !== '*' && p[i] !== s[i]) return false;
    }
    return p.length === s.length;
  };
  const route = (subject: string, reply: string | undefined, headers: Buffer | undefined, payload: Buffer) => {
    const targets = subs.filter((sub) => matches(sub.subject, subject));
    for (const sub of targets) {
      const r = reply === undefined ? '' : ` ${reply}`;
      if (headers === undefined) sub.client.write(Buffer.concat([Buffer.from(`MSG ${subject} ${sub.sid}${r} ${payload.length}\r\n`), payload, Buffer.from('\r\n')]));
      else sub.client.write(Buffer.concat([Buffer.from(`HMSG ${subject} ${sub.sid}${r} ${headers.length} ${headers.length + payload.length}\r\n`), headers, payload, Buffer.from('\r\n')]));
    }
    if (targets.length === 0 && reply !== undefined) route(reply, undefined, Buffer.from('NATS/1.0 503\r\n\r\n'), Buffer.alloc(0));
  };
  const buffers = new Map<unknown, Buffer>();
  const server = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open(socket) {
        buffers.set(socket, Buffer.alloc(0));
        socket.write('INFO {"server_id":"stub","headers":true,"max_payload":1048576}\r\n');
      },
      data(socket, chunk) {
        let buffer = Buffer.concat([buffers.get(socket) ?? Buffer.alloc(0), chunk]);
        for (;;) {
          const end = buffer.indexOf('\r\n');
          if (end < 0) break;
          const parts = buffer.toString('utf8', 0, end).split(' ');
          const verb = parts[0];
          if (verb === 'PUB' || verb === 'HPUB') {
            const total = Number(parts.at(-1));
            if (buffer.length < end + 2 + total + 2) break;
            const hdr = verb === 'HPUB' ? Number(parts.at(-2)) : 0;
            const body = buffer.subarray(end + 2, end + 2 + total);
            const reply = parts.length === (verb === 'HPUB' ? 5 : 4) ? parts[2] : undefined;
            route(parts[1] ?? '', reply, verb === 'HPUB' ? Buffer.from(body.subarray(0, hdr)) : undefined, Buffer.from(body.subarray(hdr)));
            buffer = buffer.subarray(end + 2 + total + 2);
            continue;
          }
          buffer = buffer.subarray(end + 2);
          if (verb === 'PING') socket.write('PONG\r\n');
          else if (verb === 'SUB') subs.push({ client: socket, subject: parts[1] ?? '', sid: parts.at(-1) ?? '' });
          else if (verb === 'UNSUB') subs.splice(subs.findIndex((s) => s.client === socket && s.sid === parts[1]), 1);
        }
        buffers.set(socket, buffer);
      },
    },
  });
  return { address: `127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

const decoder = new TextDecoder();

describe('faults', () => {
  test('parse a capability or an op with a kind, commas or repeats', () => {
    const faults = parseFaults(['insight:timeout,delivery.projects:none', 'delivery:slow']);
    expect(faultFor(faults, 'insight.alerts')).toBe('timeout');
    expect(faultFor(faults, 'delivery.projects')).toBe('none');
    expect(faultFor(faults, 'delivery.project')).toBe('slow');
    expect(faultFor(faults, 'identity.session.get')).toBeUndefined();
  });

  test('refuse what they do not know', () => {
    for (const bad of ['insight', 'insight:boom', 'billing:timeout', ':none', 'insight.nope:none', 'identity.login.complete:timeout']) {
      expect(() => parseFaults([bad])).toThrow();
    }
  });
});

test('shiftTimes moves whole RFC 3339 times only', () => {
  const moved = shiftTimes({ at: '2026-03-02T09:00:00Z', id: 'x-2026-03-02T09:00:00Z', list: ['2026-03-01T09:00:00.5Z'] }, 86_400_000);
  expect(moved).toEqual({ at: '2026-03-03T09:00:00Z', id: 'x-2026-03-02T09:00:00Z', list: ['2026-03-02T09:00:00Z'] });
});

test('the outbox keeps what the socket did not take, in order, until it drains', () => {
  const sent: string[] = [];
  let room = 5;
  const outbox = new Outbox((data) => {
    const taken = Math.min(room, data.length);
    room -= taken;
    sent.push(data.subarray(0, taken).toString());
    return taken;
  });
  outbox.send('PUB a 10\r\n');
  outbox.send('0123456789\r\n');
  expect(outbox.waiting).toBe(22 - 5);
  room = 1000;
  outbox.flush();
  expect(sent.join('')).toBe('PUB a 10\r\n0123456789\r\n');
  expect(outbox.waiting).toBe(0);
  // A closed socket takes nothing and loses nothing.
  const closed = new Outbox(() => -1);
  closed.send('x');
  expect(closed.waiting).toBe(1);
});

test('NATS headers round-trip, and a status line is read', () => {
  const block = encodeHeaders({ 'Lf-Session': 'abc', 'Lf-Request-Id': 'r1' });
  expect([...decodeHeaders(block)]).toEqual([['Lf-Session', 'abc'], ['Lf-Request-Id', 'r1']]);
  expect(headerStatus(encodeHeaders({}, 503))).toBe(503);
  expect(headerStatus(block)).toBeUndefined();
  expect(() => encodeHeaders({ 'Bad\r\nName': 'x' })).toThrow();
});

test('accounts: each sign-in of a scenario, named from its session', () => {
  expect(accountsOf(loadScenario('demo')).map((a) => a.handle)).toEqual(['fx-demo-mara-000001', 'fx-demo-jonas-00001', 'fx-demo-lea-0000001']);
  expect(accountsOf(loadScenario('default'))[0]?.label).toBe('Mara Lindqvist · owner');
  // The broken sign-in of `malformed` is no account.
  expect(accountsOf(loadScenario('malformed')).map((a) => a.handle)).toEqual(['fx-default-owner-0001']);
});

describe('the responder', () => {
  let stub: ReturnType<typeof stubNats>;
  let fake: FakeCapabilities;
  let client: NatsConnection;
  let tlsDir: string;
  const errors: string[] = [];
  const logged: string[] = [];

  beforeAll(async () => {
    stub = stubNats();
    tlsDir = mkdtempSync(join(tmpdir(), 'lf-fake-test-'));
    fake = await startFakeCapabilities({
      nats: stub.address,
      appOrigin: 'http://127.0.0.1:8000',
      loginPort: 0,
      tlsDir,
      clock: 'fixture',
      lifetimes: { idleMs: 1500 },
      onError: (l) => errors.push(l),
      log: (l) => logged.push(l),
    });
    await fake.ready();
    client = await connectNats(stub.address, 'test', (l) => errors.push(l));
  });

  afterAll(async () => {
    client.close();
    await fake.stop();
    stub.stop();
    rmSync(tlsDir, { recursive: true, force: true });
  });

  const call = async (id: OpId, body: unknown, headers: Record<string, string> = {}, timeoutMs = 2000) => {
    const reply = await client.request(localSubject(id), JSON.stringify(body), { headers: { 'Lf-Request-Id': 'req-1', ...headers }, timeoutMs });
    const text = decoder.decode(reply.body);
    let json: Record<string, any> | undefined;
    try {
      json = JSON.parse(text) as Record<string, any>;
    } catch {
      // empty, or bytes that are not JSON (a malformed reply)
    }
    return { status: reply.status, text, json };
  };

  /** Through the login page as a browser would; answers the session handle. */
  const signIn = async (scenario: string, fault?: string, account?: string): Promise<string> => {
    const begin = await call('identity.login.begin', { returnTo: '/projekte' });
    expect(guardReply('identity.login.begin', begin.json).ok).toBe(true);
    const authorize = new URL(begin.json?.value.authorizeUrl);
    expect(authorize.origin).toBe(fake.loginOrigin);
    authorize.searchParams.set('scenario', scenario);
    const tls = { tls: { ca: fake.certificate } } as RequestInit;
    const form = await (await fetch(authorize, tls)).text();
    const chosen = account ?? form.match(/name="account" value="([^"]+)"/)?.[1] ?? '';
    authorize.searchParams.set('account', chosen);
    if (fault !== undefined) authorize.searchParams.set('fault', fault);
    const back = await fetch(authorize, { ...tls, redirect: 'manual' });
    expect(back.status).toBe(303);
    const callback = new URL(back.headers.get('location') ?? '');
    expect(callback.origin + callback.pathname).toBe('http://127.0.0.1:8000/auth/callback');
    const request = { loginId: begin.json?.value.loginId, code: callback.searchParams.get('code'), state: callback.searchParams.get('state') };
    const done = await call('identity.login.complete', request);
    expect(guardReply('identity.login.complete', done.json).ok).toBe(true);
    expect(done.json?.value.returnTo).toBe('/projekte');
    // A code and a login id are used once.
    expect((await call('identity.login.complete', request)).json?.error.code).toBe('unauthenticated');
    return done.json?.value.handle as string;
  };

  test('a sign-in in a scenario answers that scenario to its handle only', async () => {
    const owner = await signIn('default');
    const lea = await signIn('demo', undefined, 'fx-demo-lea-0000001');
    const session = await call('identity.session.get', {}, { 'Lf-Session': owner });
    expect(guardReply('identity.session.get', session.json).ok).toBe(true);
    expect(session.json?.value.user.name).toBe('Mara Lindqvist');
    expect((await call('identity.session.get', {}, { 'Lf-Session': lea })).json?.value.roles).toEqual(['lesen']);
    const projects = await call('delivery.projects', {}, { 'Lf-Session': owner });
    expect(projects.json?.value.items.length).toBe(3);
    // ifRev as the component sends it: notModified.
    const again = await call('delivery.projects', { ifRev: projects.json?.rev }, { 'Lf-Session': owner });
    expect(again.json).toEqual({ rev: projects.json?.rev, notModified: true });
    const empty = await signIn('empty');
    expect((await call('delivery.projects', {}, { 'Lf-Session': empty })).json?.value.items).toEqual([]);
  });

  test('without a session it refuses as the kernel would, with the request id', async () => {
    const none = await call('delivery.projects', {});
    expect(none.json).toEqual({ error: { code: 'unauthenticated', message: 'no valid session', requestId: 'req-1' } });
    const forged = await call('identity.session.get', {}, { 'Lf-Session': 'fx-default-owner-0001' });
    expect(forged.json?.error.code).toBe('unauthenticated');
  });

  test('a request the guards refuse is invalid', async () => {
    const owner = await signIn('default');
    const bad = await call('delivery.projects', { surprise: 1 }, { 'Lf-Session': owner });
    expect(bad.json?.error.code).toBe('invalid');
    expect(bad.json?.error.requestId).toBe('req-1');
  });

  test('a value of a secret is in no reply, no log line and no recorded call', async () => {
    const value = 'the-value-nobody-may-see';
    const request = { project: 'shop', env: 'prod', name: 'mail-key', version: 3, value };
    const requests = [request, { ...request, version: value }, { ...request, [value]: 1 }, { ...request, value: { value } }, value];
    const sessions: string[] = [];
    for (const fault of [undefined, 'secrets:malformed', 'secrets:none', 'secrets:slow']) sessions.push(await signIn('default', fault));
    const sent = fake.calls.length;
    const answers = await Promise.all(sessions.flatMap((handle) => requests.map((body) => call('secrets.set', body, { 'Lf-Session': handle }, 4000))));
    expect(answers[0]?.json).toEqual({ value: { version: expect.any(Number) } });
    expect(answers.slice(1, requests.length).map(({ json }) => json?.error.code)).toEqual(['invalid', 'invalid', 'invalid', 'invalid']);
    expect(fake.calls.length).toBe(sent + answers.length);
    expect(logged.filter((line) => line.includes('secrets.set')).length).toBeGreaterThanOrEqual(answers.length);
    expect(JSON.stringify([answers, fake.calls, logged, errors])).not.toContain(value);
  });

  test('injected faults: timeout, no responders, malformed, slow; per session', async () => {
    const owner = await signIn('default');
    const faulty = await signIn('default', 'insight:timeout,delivery.projects:none,delivery.notices:malformed,delivery.project:slow');
    await expect(call('insight.alerts', {}, { 'Lf-Session': faulty }, 300)).rejects.toThrow('no reply');
    expect((await call('delivery.projects', {}, { 'Lf-Session': faulty })).status).toBe(503);
    const broken = await call('delivery.notices', {}, { 'Lf-Session': faulty });
    expect(broken.json === undefined || !guardReply('delivery.notices', broken.json).ok).toBe(true);
    expect(broken.text).not.toBe('');
    const started = performance.now();
    const slow = await call('delivery.project', { project: 'shop' }, { 'Lf-Session': faulty }, 4000);
    expect(performance.now() - started).toBeGreaterThanOrEqual(1900);
    expect(guardReply('delivery.project', slow.json).ok).toBe(true);
    // The owner's session is untouched.
    expect(guardReply('insight.alerts', (await call('insight.alerts', {}, { 'Lf-Session': owner })).json).ok).toBe(true);
  });

  test("a scenario's own fault applies: degraded-delivery has no responder for delivery", async () => {
    const degraded = await signIn('degraded-delivery');
    expect((await call('delivery.projects', {}, { 'Lf-Session': degraded })).status).toBe(503);
  });

  test('logout ends the session and points at the fake end-session page', async () => {
    const owner = await signIn('default');
    const out = await call('identity.logout', {}, { 'Lf-Session': owner });
    expect(guardReply('identity.logout', out.json).ok).toBe(true);
    expect(out.json?.value.endSessionUrl).toBe(`${fake.loginOrigin}/logout`);
    expect((await call('identity.session.get', {}, { 'Lf-Session': owner })).json?.error.code).toBe('unauthenticated');
  });

  test('the export form of a subject is answered too; another major or op is not', async () => {
    const owner = await signIn('default');
    const viaImport = await client.request(exportSubject('delivery.projects', 'acme-dev', 'portal'), '{}', { headers: { 'Lf-Session': owner } });
    expect(JSON.parse(decoder.decode(viaImport.body)).value.items.length).toBe(3);
    // Nobody subscribes to another major: the server's own "no responders".
    expect((await client.request('lf.cap.delivery.v2.projects', '{}', { headers: { 'Lf-Session': owner } })).status).toBe(503);
    // An unknown op of v1 reaches the fake, which does not answer it.
    await expect(client.request('lf.cap.delivery.v1.secrets', '{}', { headers: { 'Lf-Session': owner }, timeoutMs: 300 })).rejects.toThrow('no reply');
  });

  test("a code works only with its own sign-in", async () => {
    const first = await call('identity.login.begin', { returnTo: '/' });
    const second = await call('identity.login.begin', { returnTo: '/' });
    const authorize = new URL(first.json?.value.authorizeUrl);
    authorize.searchParams.set('account', 'fx-default-owner-0001');
    const back = new URL((await fetch(authorize, { tls: { ca: fake.certificate }, redirect: 'manual' } as RequestInit)).headers.get('location') ?? '');
    const crossed = await call('identity.login.complete', {
      loginId: second.json?.value.loginId,
      code: back.searchParams.get('code'),
      state: new URL(second.json?.value.authorizeUrl).searchParams.get('state'),
    });
    expect(crossed.json?.error.code).toBe('unauthenticated');
  });

  test('a session ends when idle; only a call a person caused extends it', async () => {
    const owner = await signIn('default');
    await Bun.sleep(1000);
    expect((await call('identity.session.get', {}, { 'Lf-Session': owner, 'Lf-User-Initiated': '1' })).json?.value).toBeDefined();
    await Bun.sleep(1000);
    // 2 s after the sign-in, 1 s after the person's call: still within 1.5 s idle.
    expect((await call('identity.session.get', {}, { 'Lf-Session': owner })).json?.value).toBeDefined();
    await Bun.sleep(1000);
    // A poll did not extend it.
    expect((await call('identity.session.get', {}, { 'Lf-Session': owner })).json?.error.code).toBe('unauthenticated');
  });

  test('the login page refuses an unknown sign-in, scenario or fault', async () => {
    const tls = { tls: { ca: fake.certificate } } as RequestInit;
    expect((await fetch(`${fake.loginOrigin}/authorize?state=nope`, tls)).status).toBe(400);
    const begin = await call('identity.login.begin', { returnTo: '/' });
    const authorize = new URL(begin.json?.value.authorizeUrl);
    authorize.searchParams.set('scenario', 'nope');
    expect((await fetch(authorize, tls)).status).toBe(400);
    authorize.searchParams.set('scenario', 'default');
    authorize.searchParams.set('fault', 'insight:boom');
    const page = await fetch(authorize, tls);
    expect(page.status).toBe(400);
    expect(page.headers.get('content-security-policy')).toContain("form-action 'self' http://127.0.0.1:8000");
  });

  test('the calls are recorded with their headers, and nats reported no error', () => {
    const seen = fake.calls.find((c) => c.id === 'identity.session.get');
    expect(seen?.subject).toBe('lf.cap.identity.v1.session.get');
    expect(seen?.headers['Lf-Request-Id']).toBe('req-1');
    expect(errors).toEqual([]);
  });
});
