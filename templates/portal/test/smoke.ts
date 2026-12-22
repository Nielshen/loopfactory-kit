/**
 * End-to-end smoke test of the built server, against a local
 * `nats-server -js`. Run it through `test/smoke.sh`, which starts both; or
 * by hand once they run:
 *
 *   bun test/smoke.ts [app-url] [nats-host:port]
 *
 * It starts the platform's part itself (scripts/platform.ts): the chat's
 * stream and bucket, and the fake capabilities with their login page. So
 * the server's calls over NATS get real answers: sign-in through the fake
 * login page, the session, the projects, a chat message sent and
 * polled, and injected faults per session.
 */
import { join } from 'node:path';
import { startPlatform } from '../scripts/platform.ts';

const appUrl = process.argv[2] ?? 'http://127.0.0.1:8000';
const natsAddress = process.argv[3] ?? '127.0.0.1:4222';

let failures = 0;

function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${detail}`}`);
  if (!ok) failures++;
}

/** The page, once the server answers. */
async function waitForApp(): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${appUrl}/`);
      if (res.status === 200) return;
    } catch {
      // not up yet
    }
    await Bun.sleep(500);
  }
  throw new Error(`the portal at ${appUrl} did not come up`);
}

let natsError: string | undefined;
const platform = await startPlatform({
  nats: natsAddress,
  appOrigin: appUrl,
  // Any free port: the smoke test reads the origin from the fake.
  loginPort: 0,
  // Fixture times as they are, so answers compare with fixtures/api/v1.
  clock: 'fixture',
  onError: (line) => {
    natsError ??= line;
  },
});
const { fake } = platform;

/** The server connects to NATS in the background; until then a call is 503. */
async function waitForNats(): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const login = await fetch(`${appUrl}/auth/login`, { redirect: 'manual', headers: { 'sec-fetch-site': 'none' } });
    await login.body?.cancel();
    if (login.status === 303) return;
    await Bun.sleep(200);
  }
  throw new Error(`the portal at ${appUrl} did not reach NATS at ${natsAddress}`);
}

await waitForApp();
await waitForNats();

const nonceOf = (csp: string) => csp.match(/'nonce-([0-9a-f]{32})'/)?.[1];

const index = await fetch(`${appUrl}/`);
const html = await index.text();
check('GET / serves the console', index.status === 200 && html.includes('<div id="root">'), `${index.status}`);
check('GET / is never stored', index.headers.get('cache-control') === 'no-store', `${index.headers.get('cache-control')}`);
const csp = index.headers.get('content-security-policy') ?? '';
check(
  'GET / has the strict CSP',
  csp.startsWith("default-src 'none'; script-src 'self'; ") &&
    csp.includes("frame-ancestors 'none'") &&
    csp.includes("require-trusted-types-for 'script'") &&
    !csp.includes('unsafe'),
  csp,
);
const nonce = nonceOf(csp);
check(
  'the style nonce is in the CSP and in index.html',
  nonce !== undefined && html.includes(`<meta name="lf-style-nonce" content="${nonce}"`),
  `${nonce}`,
);
const again = await fetch(`${appUrl}/`);
await again.text();
check(
  'every response gets a fresh nonce',
  nonceOf(again.headers.get('content-security-policy') ?? '') !== nonce,
);
for (const [name, value] of [
  ['cross-origin-opener-policy', 'same-origin'],
  ['cross-origin-resource-policy', 'same-origin'],
  ['x-frame-options', 'DENY'],
  ['x-content-type-options', 'nosniff'],
] as const) {
  check(`GET / has ${name}`, index.headers.get(name) === value, `${index.headers.get(name)}`);
}
const requestId = index.headers.get('lf-request-id') ?? '';
check(
  'a request id, a UUID v7 from the host clock and randomness',
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId),
  requestId,
);
check('the build id', (index.headers.get('lf-build') ?? '') !== '');

const theme = await fetch(`${appUrl}/theme.js`);
check('theme.js is served as a script', theme.status === 200 && (theme.headers.get('content-type') ?? '').startsWith('text/javascript'));

const script = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
const asset = script ? await fetch(`${appUrl}${script}`) : undefined;
check(
  'the hashed script is served immutable',
  asset?.status === 200 &&
    (asset.headers.get('cache-control') ?? '').includes('immutable') &&
    (asset.headers.get('content-type') ?? '').startsWith('text/javascript'),
  `${asset?.status} ${asset?.headers.get('cache-control')}`,
);

// Through the real host: the stored gzip with its headers, and the same
// bytes inflated for a client without gzip.
const packed = script
  ? await fetch(`${appUrl}${script}`, { headers: { 'accept-encoding': 'gzip' }, decompress: false } as RequestInit)
  : undefined;
const raw = new Uint8Array((await packed?.arrayBuffer()) ?? new ArrayBuffer(0));
const plain = script ? await fetch(`${appUrl}${script}`, { headers: { 'accept-encoding': 'identity' } }) : undefined;
const inflatedText = new Uint8Array((await plain?.arrayBuffer()) ?? new ArrayBuffer(0));
check(
  'the hashed script goes out as gzip to a gzip client',
  packed?.headers.get('content-encoding') === 'gzip' && packed.headers.get('vary') === 'accept-encoding',
  `${packed?.headers.get('content-encoding')} ${packed?.headers.get('vary')}`,
);
let sameBytes = false;
try {
  sameBytes = inflatedText.length > 0 && Buffer.from(Bun.gunzipSync(raw)).equals(Buffer.from(inflatedText));
} catch {
  // not gzip
}
check(
  'and inflated to the same bytes for a client without gzip',
  plain?.headers.get('content-encoding') === null && sameBytes,
  `${plain?.headers.get('content-encoding')} ${raw.length} ${inflatedText.length}`,
);

const route = await fetch(`${appUrl}/projekte/shop/monitoring`);
check('a UI route gets index.html', route.status === 200 && (await route.text()).includes('<div id="root">'));

const stale = await fetch(`${appUrl}/assets/index-gone.js`);
check('a missing hashed asset is 404', stale.status === 404, `${stale.status}`);

type Envelope = { error?: { code?: string; requestId?: string } } | null;
// As the console's own page sends it: the browser sets Fetch Metadata.
const api = await fetch(`${appUrl}/api/v1/unrouted`, { headers: { 'sec-fetch-site': 'same-origin' } });
const apiBody = (await api.json().catch(() => null)) as Envelope;
check(
  '/api without a route: the error envelope, with the request id',
  api.status === 404 &&
    apiBody?.error?.code === 'not-found' &&
    apiBody.error.requestId === api.headers.get('lf-request-id') &&
    api.headers.get('cache-control') === 'no-store',
  `${api.status} ${JSON.stringify(apiBody)}`,
);

const crossSite = await fetch(`${appUrl}/api/v1/session`, { headers: { 'sec-fetch-site': 'cross-site' } });
const crossSiteBody = (await crossSite.json().catch(() => null)) as Envelope;
check(
  '/api from another site is refused before routing',
  crossSite.status === 403 && crossSiteBody?.error?.code === 'forbidden',
  `${crossSite.status} ${JSON.stringify(crossSiteBody)}`,
);

const anonymous = await fetch(`${appUrl}/api/v1/session`, { headers: { 'sec-fetch-site': 'same-origin' } });
const anonymousBody = (await anonymous.json().catch(() => null)) as Envelope;
check(
  'a read route without a session: 401, before any bus call',
  anonymous.status === 401 && anonymousBody?.error?.code === 'unauthenticated',
  `${anonymous.status} ${JSON.stringify(anonymousBody)}`,
);

// With a well-formed handle the route calls identity over NATS; the fake
// capabilities know no such session.
const stranger = await fetch(`${appUrl}/api/v1/projects`, {
  headers: { 'sec-fetch-site': 'same-origin', cookie: '__Host-lf_session=fx-smoke-nobody-0001' },
});
const strangerBody = (await stranger.json().catch(() => null)) as Envelope;
check(
  'a handle identity does not know: 401 from identity, over the real bus',
  stranger.status === 401 && strangerBody?.error?.code === 'unauthenticated',
  `${stranger.status} ${JSON.stringify(strangerBody)}`,
);

const post = await fetch(`${appUrl}/`, { method: 'POST' });
check('files refuse POST', post.status === 405 && post.headers.get('allow') === 'GET, HEAD', `${post.status}`);

const big = await fetch(`${appUrl}/api/v1/chat`, { method: 'POST', body: 'x'.repeat(70 * 1024) });
const bigBody = (await big.json().catch(() => null)) as Envelope;
check(
  'an oversized body is refused, with the CSP',
  big.status === 413 &&
    bigBody?.error?.code === 'invalid' &&
    (big.headers.get('content-security-policy') ?? '').startsWith("default-src 'none'"),
  `${big.status}`,
);

/**
 * The same body streamed, without `Content-Length` (Bun sends it chunked):
 * the server stops reading at the cap and answers 413 all the same.
 */
function streamedBody(bytes: number): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(8 * 1024).fill(0x78);
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= bytes) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
      sent += chunk.length;
    },
  });
}
let streamedStatus = 'no answer';
let streamedBodyJson: Envelope = null;
let streamedCsp = '';
try {
  const streamed = await fetch(`${appUrl}/api/v1/chat`, {
    method: 'POST',
    body: streamedBody(70 * 1024),
    duplex: 'half',
  } as RequestInit);
  streamedStatus = `${streamed.status}`;
  streamedCsp = streamed.headers.get('content-security-policy') ?? '';
  streamedBodyJson = (await streamed.json().catch(() => null)) as Envelope;
} catch (error) {
  streamedStatus = `error: ${error}`;
}
check(
  'an oversized streamed body without Content-Length is refused, with the envelope',
  streamedStatus === '413' &&
    streamedBodyJson?.error?.code === 'invalid' &&
    typeof streamedBodyJson.error.requestId === 'string' &&
    streamedCsp.startsWith("default-src 'none'"),
  `${streamedStatus} ${JSON.stringify(streamedBodyJson)}`,
);

// ---------------------------------------------------------------------
// With the fake capabilities: a sign-in through the fake login page, then
// the routes over the real bus, per session.

const sameOrigin = { 'sec-fetch-site': 'same-origin' };
const write = { ...sameOrigin, 'x-lf-csrf': '1', 'content-type': 'application/json', 'lf-user-initiated': '1' };
/** The login page's certificate is self-signed: trusted here as the CA. */
const tls = { tls: { ca: fake.certificate } } as RequestInit;

/** `name=value` of a cookie the response sets. */
function cookieOf(response: Response, name: string): string | undefined {
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(';')[0] ?? '';
    if (pair.startsWith(`${name}=`) && pair.length > name.length + 1) return pair;
  }
  return undefined;
}

interface SignIn {
  cookie: string;
  landedOn: string;
}

/**
 * The browser's way in: `/auth/login`, the fake login page (its form, then
 * an account with `?scenario=` and `?fault=`), `/auth/callback` with the
 * login cookie. Checks each step when `verbose`.
 */
async function signIn(scenario: string, fault?: string, verbose = false): Promise<SignIn | undefined> {
  const begin = await fetch(`${appUrl}/auth/login?return_to=%2Fprojekte`, {
    redirect: 'manual',
    headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
  });
  const loginCookie = cookieOf(begin, '__Host-lf_login');
  const authorize = new URL(begin.headers.get('location') ?? 'about:blank');
  if (verbose) {
    check(
      '/auth/login: identity.login.begin answers, 303 to the fake login page with the login cookie',
      begin.status === 303 && authorize.origin === fake.loginOrigin && loginCookie !== undefined,
      `${begin.status} ${authorize.origin} ${loginCookie}`,
    );
  }
  if (loginCookie === undefined) return undefined;

  authorize.searchParams.set('scenario', scenario);
  const form = await fetch(authorize, tls);
  const html = await form.text();
  const account = html.match(/name="account" value="([^"]+)"/)?.[1];
  if (verbose) {
    check(
      'the fake login page offers the scenario\'s accounts',
      form.status === 200 && account !== undefined && html.includes('Mara Lindqvist'),
      `${form.status}`,
    );
  }
  if (account === undefined) return undefined;

  authorize.searchParams.set('account', account);
  if (fault !== undefined) authorize.searchParams.set('fault', fault);
  const picked = await fetch(authorize, { ...tls, redirect: 'manual' });
  const back = picked.headers.get('location') ?? '';
  if (verbose) {
    check('the login page sends the browser back to /auth/callback', picked.status === 303 && back.startsWith(`${appUrl}/auth/callback?code=`), `${picked.status} ${back}`);
  }

  const done = await fetch(back, {
    redirect: 'manual',
    headers: { cookie: loginCookie, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
  });
  const cookie = cookieOf(done, '__Host-lf_session');
  const landedOn = done.headers.get('location') ?? '';
  if (verbose) {
    check(
      '/auth/callback: identity.login.complete answers, 303 to return_to with the session cookie',
      done.status === 303 && landedOn === '/projekte' && cookie !== undefined,
      `${done.status} ${landedOn} ${cookie !== undefined}`,
    );
    const replayed = await fetch(back, {
      redirect: 'manual',
      headers: { cookie: loginCookie, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    });
    check('a code is used once: the same callback again is 401', replayed.status === 401, `${replayed.status}`);
  }
  return cookie === undefined ? undefined : { cookie, landedOn };
}

const get = (path: string, cookie: string) => fetch(`${appUrl}${path}`, { headers: { ...sameOrigin, cookie } });

const owner = await signIn('default', undefined, true);
const ownerCookie = owner?.cookie ?? '';

// The first call of a signed-in session over NATS.
const session = await get('/api/v1/session', ownerCookie);
const sessionBody = (await session.json().catch(() => null)) as { user?: { name?: string }; permissions?: string[] } | null;
check(
  'GET /api/v1/session: identity.session.get answered over NATS',
  session.status === 200 && sessionBody?.user?.name === 'Mara Lindqvist' && (sessionBody.permissions ?? []).includes('console.chat.send'),
  `${session.status} ${JSON.stringify(sessionBody)}`,
);
const seen = fake.calls.findLast((c) => c.id === 'identity.session.get');
check(
  'the call arrives on its local subject, with the session and the request id',
  seen?.subject === 'lf.cap.identity.v1.session.get' &&
    seen.headers['Lf-Session'] !== undefined &&
    `__Host-lf_session=${seen.headers['Lf-Session']}` === ownerCookie &&
    seen.headers['Lf-Request-Id'] === session.headers.get('lf-request-id'),
  JSON.stringify(seen),
);

const projects = await get('/api/v1/projects', ownerCookie);
const projectsText = await projects.text();
const expected = await Bun.file(join(import.meta.dir, '..', 'fixtures', 'api', 'v1', 'default', 'projects.json')).json();
let projectsBody: unknown = null;
try {
  projectsBody = JSON.parse(projectsText);
} catch {
  // reported below
}
check(
  'GET /api/v1/projects: the BFF answer of the default scenario, as fixtures/api/v1 has it',
  projects.status === 200 && Bun.deepEquals(projectsBody, expected) && projects.headers.get('etag') !== null,
  `${projects.status} ${projectsText.slice(0, 300)}`,
);
const etag = projects.headers.get('etag') ?? '';
const again304 = await fetch(`${appUrl}/api/v1/projects`, { headers: { ...sameOrigin, cookie: ownerCookie, 'if-none-match': etag } });
check('the same read with its ETag: 304, through ifRev and notModified', again304.status === 304, `${again304.status}`);

// Send and poll.
const channelsBefore = (await (await get('/api/v1/pulse', ownerCookie)).json().catch(() => null)) as {
  channels?: { id: string; lastSeq?: string }[];
} | null;
const before = channelsBefore?.channels?.find((c) => c.id === 'plattform')?.lastSeq;
const key = `smoke-${Date.now()}`;
const sendOnce = () =>
  fetch(`${appUrl}/api/v1/chat/channels/plattform/messages`, {
    method: 'POST',
    headers: { ...write, cookie: ownerCookie, 'idempotency-key': key },
    body: JSON.stringify({ text: 'Aus dem Smoke-Test.' }),
  });
const sent = await sendOnce();
const sentBody = (await sent.json().catch(() => null)) as { id?: string; seq?: string; channel?: string } | null;
check(
  'POST a chat message: 201, through the stream and the bucket',
  sent.status === 201 && sentBody?.channel === 'plattform' && typeof sentBody.seq === 'string',
  `${sent.status} ${JSON.stringify(sentBody)}`,
);
const retried = await sendOnce();
const retriedBody = (await retried.json().catch(() => null)) as { id?: string } | null;
check('the same Idempotency-Key again: 200 with the first message', retried.status === 200 && retriedBody?.id === sentBody?.id, `${retried.status}`);
const pulse = await get('/api/v1/pulse', ownerCookie);
const pulseBody = (await pulse.json().catch(() => null)) as { channels?: { id: string; lastSeq?: string }[] } | null;
const after = pulseBody?.channels?.find((c) => c.id === 'plattform')?.lastSeq;
check(
  'the pulse shows the channel moved to the message',
  pulse.status === 200 && after === sentBody?.seq && after !== before,
  `${pulse.status} ${before} -> ${after}`,
);
const page = await get(`/api/v1/chat/channels/plattform/messages${before === undefined ? '' : `?after=${before}`}`, ownerCookie);
const pageBody = (await page.json().catch(() => null)) as { items?: { id: string }[] } | null;
check(
  'polling the channel after the old position returns the message',
  page.status === 200 && (pageBody?.items ?? []).some((m) => m.id === sentBody?.id),
  `${page.status} ${JSON.stringify(pageBody).slice(0, 300)}`,
);

// Per session: another scenario, and injected faults. The owner's session
// is untouched by them.
const empty = await signIn('empty');
const emptyProjects = (await (await get('/api/v1/projects', empty?.cookie ?? '')).json().catch(() => null)) as { items?: unknown[] } | null;
check('?scenario=empty: another session sees another world', Array.isArray(emptyProjects?.items) && emptyProjects.items.length === 0, JSON.stringify(emptyProjects));

const monitoring = '/api/v1/projects/shop/monitoring?env=prod&range=1h';
const slowInsight = await signIn('default', 'insight:timeout');
const timedOut = await get(monitoring, slowInsight?.cookie ?? '');
const timedOutBody = (await timedOut.json().catch(() => null)) as Envelope;
check('?fault=insight:timeout: monitoring is 504 timeout', timedOut.status === 504 && timedOutBody?.error?.code === 'timeout', `${timedOut.status} ${JSON.stringify(timedOutBody)}`);
const stillOk = await get(monitoring, ownerCookie);
check('the owner\'s session still reads monitoring', stillOk.status === 200, `${stillOk.status}`);

const noDelivery = await signIn('default', 'delivery:none');
const unavailable = await get('/api/v1/projects', noDelivery?.cookie ?? '');
const unavailableBody = (await unavailable.json().catch(() => null)) as Envelope;
check('?fault=delivery:none: no responders, projects is 503 unavailable', unavailable.status === 503 && unavailableBody?.error?.code === 'unavailable', `${unavailable.status} ${JSON.stringify(unavailableBody)}`);

const brokenDelivery = await signIn('default', 'delivery:malformed');
const broken = await get('/api/v1/projects', brokenDelivery?.cookie ?? '');
check('?fault=delivery:malformed: a reply that breaks the protocol is 502', broken.status === 502, `${broken.status}`);

// Sign-out ends the session at identity, and the provider's session at the fake login page.
const out = await fetch(`${appUrl}/auth/logout`, { method: 'POST', headers: { ...write, cookie: ownerCookie } });
const outBody = (await out.json().catch(() => null)) as { endSessionUrl?: string } | null;
check('POST /auth/logout: identity.logout, then the provider\'s end-session page', out.status === 200 && outBody?.endSessionUrl === `${fake.loginOrigin}/logout`, `${out.status} ${JSON.stringify(outBody)}`);
const afterLogout = await get('/api/v1/session', ownerCookie);
check('the old handle is unauthenticated after the logout', afterLogout.status === 401, `${afterLogout.status}`);

check('nats-server reported no error', natsError === undefined, natsError ?? '');
await platform.stop();

if (failures > 0) {
  console.error(`${failures} smoke check(s) failed`);
  process.exit(1);
}
console.log('smoke: all checks passed');
