/**
 * The fake capabilities: one NATS responder on `lf.cap.<cap>.v1.>` for
 * `identity`, `delivery`, `insight` and `secrets` that answers from the
 * scenario catalogue, with a fake login page in place of Zitadel. For a local run
 * of a console (`bun run dev`, the smoke test, the browser journeys); never
 * in a product build.
 *
 * **Per session.** The person picks a scenario, an account and faults on
 * the login page. `identity.login.complete` then answers a fresh handle of
 * the fake's own, bound to that choice, and every later call carrying the
 * handle in `Lf-Session` is answered from that scenario as the account's
 * fixture session. Two tabs signed in to two scenarios see two worlds.
 *
 * **As the real kernel would.** Each call is checked with `guardRequest`
 * (`invalid` otherwise); a session op without a known handle, or after
 * the session's absolute or idle end (only a call with
 * `Lf-User-Initiated: 1` extends the idle time), is `unauthenticated`; an error carries the call's `Lf-Request-Id`; a read
 * whose `ifRev` is current answers `notModified`. The fixture's own faults
 * (`timeout`, `no-responders`) and delays apply, and so do the session's
 * injected faults ([`faults.ts`](./faults.ts)). Fixture times are moved
 * to the present by default, so the world looks current; `clock: 'fixture'`
 * keeps them at `FIXTURE_NOW`.
 *
 * On a local NATS server the app's account imports nothing, so a call
 * arrives on its local subject `lf.cap.<cap>.v1.<op>`; behind an account import it is
 * `lf.cap.<cap>.v1.<ns>.<app>.<op>`. Both parse.
 *
 * CLI: `bun responder.ts --nats 127.0.0.1:4222 --app http://127.0.0.1:8000
 * [--login-port 8001] [--tls-dir <dir>] [--scenario default] [--clock fixture]`.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { guardRequest } from '../guards.ts';
import { opSpec } from '../ops.ts';
import { type Answer, answer, FIXTURE_NOW, loadScenario, matchExchange, SCENARIOS, type Scenario, type ScenarioName } from '../scenarios.ts';
import { CAPABILITIES, HEADERS, parseExportSubject, parseLocalSubject, SUBJECT_PREFIX, PROTOCOL_MAJOR } from '../subjects.ts';
import type { OpId } from '../types.ts';
import { type FaultKind, type Faults, faultFor, SLOW_MS } from './faults.ts';
import { type Account, ensureCertificate, FAKE_MARK, type LoginPage, startLoginPage } from './login-page.ts';
import { connectNats, header, type NatsConnection, type NatsMessage } from './nats.ts';

export { FAKE_MARK } from './login-page.ts';
export { type FaultKind, type Faults, FAULT_KINDS, parseFaults } from './faults.ts';
export { connectNats, ensureBucket, ensureStream, type NatsConnection } from './nats.ts';

export interface FakeOptions {
  /** The nats-server, `host:port`. */
  nats: string;
  /** The app's origin, where the login page sends the browser back. */
  appOrigin: string;
  /** The login page's port on 127.0.0.1; 0 picks a free one. Default 8001. */
  loginPort?: number;
  /** Where the login page's certificate is kept. Default: a directory under the system's temp dir. */
  tlsDir?: string;
  /** Lifetimes in ms; the platform's by default (sign-in 10 min, session 12 h, idle 60 min). For tests. */
  lifetimes?: { loginMs?: number; absoluteMs?: number; idleMs?: number };
  /** The scenario of `login.begin` and the one the login page preselects. Default `default`. */
  scenario?: ScenarioName;
  /** `now` (default) moves every fixture time by now − `FIXTURE_NOW`; `fixture` keeps them. */
  clock?: 'now' | 'fixture';
  /** A line per call and per problem. Default: nothing. */
  log?: (line: string) => void;
  /** A `-ERR` from nats-server, or the connection lost. Default: `log`. */
  onError?: (line: string) => void;
}

/** One call as the fake saw it, for tests. */
export interface CallRecord {
  subject: string;
  id: OpId;
  /** Every header of the call, as the host sent it. */
  headers: Record<string, string>;
  /** What the fake did: `reply`, `error:<code>`, `timeout`, `no-responders`, `malformed`. */
  outcome: string;
}

export interface FakeCapabilities {
  /** The login page's origin, `https://127.0.0.1:<port>`. */
  loginOrigin: string;
  /** The login page's certificate in PEM, for a test's `fetch`. */
  certificate: string;
  /** The last calls, oldest first (at most 1000). */
  calls: CallRecord[];
  /** Waits until the server has the subscriptions. */
  ready(): Promise<void>;
  stop(): Promise<void>;
}

interface Login {
  state: string;
  returnTo: string;
  expiresAtMs: number;
}

interface Code {
  loginId: string;
  scenario: ScenarioName;
  account: string;
  faults: Faults;
  expiresAtMs: number;
}

interface Session {
  scenario: ScenarioName;
  /** The account's fixture handle, which the scenario's exchanges match. */
  fixtureHandle: string;
  faults: Faults;
  /** When it ends whatever happens. */
  expiresAtMs: number;
  /** When it ends unless a call a person caused (`Lf-User-Initiated: 1`) comes first. */
  idleExpiresAtMs: number;
}

/** As the platform's: 10 minutes for a sign-in, 12 h absolute, 60 min idle. */
const DEFAULT_LOGIN_MS = 10 * 60_000;
const DEFAULT_ABSOLUTE_MS = 12 * 3600_000;
const DEFAULT_IDLE_MS = 60 * 60_000;
const MAX_SESSIONS = 10_000;
const MAX_CALLS = 1000;

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a reply's bytes are JSON with a `value`: neither an error nor broken. */
function isValueBody(body: string): boolean {
  try {
    const parsed: unknown = JSON.parse(body);
    return isObject(parsed) && isObject(parsed.value);
  } catch {
    return false;
  }
}

/** 256 random bits, base64url: a handle `is_handle` accepts. */
function randomId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `${prefix}${Buffer.from(bytes).toString('base64url')}`;
}

/** RFC 3339 in UTC without fractions, as the fixtures write it. */
function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Every string that is a whole RFC 3339 UTC time, moved by `offsetMs`. */
export function shiftTimes(value: unknown, offsetMs: number): unknown {
  if (offsetMs === 0) return value;
  if (typeof value === 'string') return RFC3339.test(value) ? iso(Date.parse(value) + offsetMs) : value;
  if (Array.isArray(value)) return value.map((item) => shiftTimes(item, offsetMs));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shiftTimes(item, offsetMs)]));
  return value;
}

/** The accounts of a scenario: each sign-in its `login.complete` answers with a handle. */
export function accountsOf(scenario: Scenario): Account[] {
  const complete = scenario.ops.get('identity.login.complete')?.fixture;
  const session = scenario.ops.get('identity.session.get')?.fixture;
  const accounts: Account[] = [];
  for (const exchange of complete?.exchanges ?? []) {
    if (exchange.malformed === true || !isObject(exchange.reply) || !isObject(exchange.reply.value)) continue;
    const handle = exchange.reply.value.handle;
    if (typeof handle !== 'string' || accounts.some((a) => a.handle === handle)) continue;
    const who = session === undefined ? undefined : matchExchange(session, { session: handle, request: {} });
    const value = isObject(who?.reply) && who.malformed !== true && isObject(who.reply.value) ? who.reply.value : undefined;
    const user = isObject(value?.user) ? value.user : undefined;
    const roles = Array.isArray(value?.roles) ? value.roles.join(', ') : '';
    const name = typeof user?.name === 'string' ? user.name : handle;
    accounts.push({ handle, label: roles === '' ? name : `${name} · ${roles}` });
  }
  return accounts;
}

/** Starts the responder and the login page; resolves once both listen. */
export async function startFakeCapabilities(options: FakeOptions): Promise<FakeCapabilities> {
  const log = options.log ?? (() => undefined);
  const LOGIN_MS = options.lifetimes?.loginMs ?? DEFAULT_LOGIN_MS;
  const ABSOLUTE_MS = options.lifetimes?.absoluteMs ?? DEFAULT_ABSOLUTE_MS;
  const IDLE_MS = options.lifetimes?.idleMs ?? DEFAULT_IDLE_MS;
  const defaultScenario = options.scenario ?? 'default';
  const offsetMs = options.clock === 'fixture' ? 0 : Math.round((Date.now() - Date.parse(FIXTURE_NOW)) / 60_000) * 60_000;

  const scenarios = new Map<ScenarioName, Scenario>();
  const scenario = (name: ScenarioName): Scenario => {
    let loaded = scenarios.get(name);
    if (loaded === undefined) {
      loaded = loadScenario(name);
      scenarios.set(name, loaded);
    }
    return loaded;
  };
  const accounts = (name: ScenarioName): Account[] => {
    const own = accountsOf(scenario(name));
    // A scenario whose sign-in fails (identity-down) offers the default's
    // accounts; its own `login.complete` then fails as it should.
    return own.length > 0 ? own : accountsOf(scenario('default'));
  };

  const logins = new Map<string, Login>();
  const loginsByState = new Map<string, string>();
  const codes = new Map<string, Code>();
  const sessions = new Map<string, Session>();
  const calls: CallRecord[] = [];

  const sweep = () => {
    const now = Date.now();
    for (const [id, login] of logins) {
      if (login.expiresAtMs < now) {
        logins.delete(id);
        loginsByState.delete(login.state);
      }
    }
    for (const [code, entry] of codes) if (entry.expiresAtMs < now) codes.delete(code);
  };

  // Without a directory, a fresh private one: a shared temp dir is no place to reuse a key from.
  const tls = ensureCertificate(options.tlsDir ?? mkdtempSync(join(tmpdir(), `${FAKE_MARK}-`)));
  const loginPage: LoginPage = startLoginPage(
    {
      appOrigin: options.appOrigin,
      defaultScenario,
      pending: (state) => {
        sweep();
        return loginsByState.has(state);
      },
      accounts,
      issueCode: (state, name, account, faults) => {
        const loginId = loginsByState.get(state);
        if (loginId === undefined || !accounts(name).some((a) => a.handle === account)) return undefined;
        const code = randomId('fk-code-');
        codes.set(code, { loginId, scenario: name, account, faults, expiresAtMs: Date.now() + LOGIN_MS });
        return code;
      },
    },
    { host: '127.0.0.1', port: options.loginPort ?? 8001, tls },
  );

  const nats: NatsConnection = await connectNats(options.nats, FAKE_MARK, options.onError ?? ((line) => log(`fake: nats-server answered ${line}`)));

  const record = (entry: CallRecord) => {
    calls.push(entry);
    if (calls.length > MAX_CALLS) calls.shift();
    log(`fake: ${entry.id} ${entry.outcome}`);
  };

  /** Sends `body` (or a status) to the caller after `delayMs`. */
  const send = (message: NatsMessage, delayMs: number, body: string | { status: number }) => {
    const replyTo = message.replyTo;
    if (replyTo === undefined) return;
    const go = () => {
      if (typeof body === 'string') nats.publish(replyTo, body);
      else nats.publish(replyTo, '', { status: body.status });
    };
    if (delayMs > 0) setTimeout(go, delayMs);
    else go();
  };

  const errorBody = (code: string, message: string, requestId: string | undefined) =>
    JSON.stringify({ error: { code, message, ...(requestId === undefined ? {} : { requestId }) } });

  /** A fixture's reply with the call's request id in an error, and times moved. */
  const finish = (body: string, requestId: string | undefined): string => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return body;
    }
    if (isObject(parsed) && isObject(parsed.error) && parsed.error.requestId === undefined && requestId !== undefined) {
      parsed = { ...parsed, error: { ...parsed.error, requestId } };
    }
    return JSON.stringify(shiftTimes(parsed, offsetMs));
  };

  /** Applies a fixture's answer: its fault, its reply, or `not-found`. */
  const reply = (message: NatsMessage, entry: Omit<CallRecord, 'outcome'>, result: Answer, requestId: string | undefined, extraMs = 0) => {
    const delayMs = result.delayMs + extraMs;
    if (result.kind === 'fault') {
      if (result.fault === 'timeout') return record({ ...entry, outcome: 'timeout' });
      record({ ...entry, outcome: 'no-responders' });
      return send(message, delayMs, { status: 503 });
    }
    if (result.kind === 'none') {
      record({ ...entry, outcome: 'error:not-found' });
      return send(message, delayMs, errorBody('not-found', 'no such thing', requestId));
    }
    const body = finish(result.body, requestId);
    let code = 'reply';
    try {
      const parsed: unknown = JSON.parse(body);
      if (isObject(parsed) && isObject(parsed.error) && typeof parsed.error.code === 'string') code = `error:${parsed.error.code}`;
    } catch {
      code = 'raw';
    }
    record({ ...entry, outcome: code });
    send(message, delayMs, body);
  };

  /** An injected fault; `undefined` when the call goes on as usual (or `slow`). */
  const inject = (message: NatsMessage, entry: Omit<CallRecord, 'outcome'>, fault: FaultKind | undefined): boolean => {
    if (fault === 'timeout') {
      record({ ...entry, outcome: 'timeout' });
      return true;
    }
    if (fault === 'none') {
      record({ ...entry, outcome: 'no-responders' });
      send(message, 0, { status: 503 });
      return true;
    }
    if (fault === 'malformed') {
      const broken = scenario('malformed').ops.get(entry.id)?.fixture.exchanges.find((e) => e.malformed === true);
      const body = broken === undefined ? '{"value":' : (broken.raw ?? JSON.stringify(broken.reply));
      record({ ...entry, outcome: 'malformed' });
      send(message, 0, body);
      return true;
    }
    return false;
  };

  const onCall = (message: NatsMessage) => {
    const parsed = parseLocalSubject(message.subject) ?? parseExportSubject(message.subject);
    // Not an op of v1: a real capability does not answer either.
    if (parsed === undefined || message.replyTo === undefined) {
      log(`fake: no op on ${message.subject}`);
      return;
    }
    const id = parsed.id;
    const entry = { subject: message.subject, id, headers: Object.fromEntries(message.headers) };
    const requestId = header(message.headers, HEADERS.requestId);
    let body: unknown;
    try {
      body = JSON.parse(Buffer.from(message.body).toString('utf8'));
    } catch {
      body = undefined;
    }
    const checked = guardRequest(id, body);
    if (!checked.ok) {
      record({ ...entry, outcome: 'error:invalid' });
      return send(message, 0, errorBody('invalid', checked.problems.map((p) => `${p.path}: ${p.message}`).join('; '), requestId));
    }
    if (opSpec(id).status !== 'stable') {
      record({ ...entry, outcome: 'error:forbidden' });
      return send(message, 0, errorBody('forbidden', 'reserved op', requestId));
    }

    if (id === 'identity.login.begin') {
      const world = scenario(defaultScenario);
      const result = answer(world, id, { request: body });
      if (result.kind === 'fault' || (result.kind === 'reply' && !isValueBody(result.body))) {
        return reply(message, entry, result, requestId);
      }
      sweep();
      const loginId = randomId('fk-login-');
      const state = randomId('');
      const returnTo = isObject(body) && typeof body.returnTo === 'string' ? body.returnTo : '/';
      logins.set(loginId, { state, returnTo, expiresAtMs: Date.now() + LOGIN_MS });
      loginsByState.set(state, loginId);
      const authorize = new URL('/authorize', loginPage.origin);
      authorize.searchParams.set('state', state);
      const value = { loginId, authorizeUrl: authorize.href, expiresAt: iso(Date.now() + LOGIN_MS) };
      record({ ...entry, outcome: 'reply' });
      return send(message, result.delayMs, JSON.stringify({ value }));
    }

    if (id === 'identity.login.complete') {
      const request = body as { loginId: string; code: string; state: string };
      sweep();
      const login = logins.get(request.loginId);
      const code = codes.get(request.code);
      const valid = login !== undefined && login.state === request.state && code !== undefined && code.loginId === request.loginId;
      // A login id and a code are used once, whatever the outcome.
      if (login !== undefined) {
        logins.delete(request.loginId);
        loginsByState.delete(login.state);
      }
      codes.delete(request.code);
      if (!valid) {
        record({ ...entry, outcome: 'error:unauthenticated' });
        return send(message, 0, errorBody('unauthenticated', 'state, code or login do not match', requestId));
      }
      const world = scenario(code.scenario);
      const resolved = world.ops.get(id);
      const delayMs = world.delayMs + (resolved?.fixture.delayMs ?? 0);
      if (resolved?.fixture.fault !== undefined) return reply(message, entry, { kind: 'fault', fault: resolved.fixture.fault, delayMs }, requestId);
      const handle = randomId('fk-');
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string);
      const now = Date.now();
      sessions.set(handle, { scenario: code.scenario, fixtureHandle: code.account, faults: code.faults, expiresAtMs: now + ABSOLUTE_MS, idleExpiresAtMs: now + IDLE_MS });
      const value = { handle, returnTo: login.returnTo, expiresAt: iso(now + ABSOLUTE_MS), idleExpiresAt: iso(now + IDLE_MS) };
      record({ ...entry, outcome: 'reply' });
      return send(message, delayMs, JSON.stringify({ value }));
    }

    // Every other op needs a session the fake issued.
    const handle = header(message.headers, HEADERS.session);
    let session = handle === undefined ? undefined : sessions.get(handle);
    const now = Date.now();
    if (session !== undefined && (now >= session.expiresAtMs || now >= session.idleExpiresAtMs)) {
      sessions.delete(handle as string);
      session = undefined;
    }
    // Only a call a person caused extends the idle time; a poll does not.
    if (session !== undefined && header(message.headers, HEADERS.userInitiated) === '1') {
      session.idleExpiresAtMs = Math.min(session.expiresAtMs, now + IDLE_MS);
    }
    if (session === undefined) {
      record({ ...entry, outcome: 'error:unauthenticated' });
      return send(message, 0, errorBody('unauthenticated', 'no valid session', requestId));
    }
    const fault = faultFor(session.faults, id);
    if (inject(message, entry, fault)) return;
    const world = scenario(session.scenario);
    const result = answer(world, id, { session: session.fixtureHandle, request: body });
    if (id === 'identity.logout' && result.kind === 'reply' && isValueBody(result.body)) {
      const parsedReply = JSON.parse(result.body) as { value: Record<string, unknown> };
      sessions.delete(handle as string);
      // The provider's end-session page is the fake login page's.
      const value = { ...parsedReply.value, endSessionUrl: new URL('/logout', loginPage.origin).href };
      return reply(message, entry, { ...result, body: JSON.stringify({ value }) }, requestId, fault === 'slow' ? SLOW_MS : 0);
    }
    reply(message, entry, result, requestId, fault === 'slow' ? SLOW_MS : 0);
  };

  for (const cap of CAPABILITIES) nats.subscribe(`${SUBJECT_PREFIX}.${cap}.${PROTOCOL_MAJOR}.>`, onCall);

  return {
    loginOrigin: loginPage.origin,
    certificate: loginPage.certificate,
    calls,
    ready: () => nats.flush(),
    async stop() {
      nats.close();
      await loginPage.stop();
    },
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      nats: { type: 'string', default: '127.0.0.1:4222' },
      app: { type: 'string', default: 'http://127.0.0.1:8000' },
      'login-port': { type: 'string', default: '8001' },
      'tls-dir': { type: 'string' },
      scenario: { type: 'string', default: 'default' },
      clock: { type: 'string', default: 'now' },
    },
  });
  const name = values.scenario;
  if (!(SCENARIOS as readonly string[]).includes(name)) throw new Error(`unknown scenario ${name}; one of ${SCENARIOS.join(', ')}`);
  if (values.clock !== 'now' && values.clock !== 'fixture') throw new Error('--clock is now or fixture');
  const fake = await startFakeCapabilities({
    nats: values.nats,
    appOrigin: values.app,
    loginPort: Number(values['login-port']),
    ...(values['tls-dir'] === undefined ? {} : { tlsDir: values['tls-dir'] }),
    scenario: name as ScenarioName,
    clock: values.clock,
    log: (line) => console.log(line),
  });
  await fake.ready();
  console.log(`fake capabilities on ${values.nats}; login page ${fake.loginOrigin}; scenario ${name}`);
  const stop = () => void fake.stop().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
