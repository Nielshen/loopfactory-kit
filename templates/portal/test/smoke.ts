/**
 * End-to-end smoke test of the built component under `wash dev`. Run it
 * through `test/smoke.sh`, which starts it; or by hand once it runs:
 *
 *   bun test/smoke.ts [app-url]
 */

const appUrl = process.argv[2] ?? 'http://127.0.0.1:8000';

let failures = 0;

function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${detail}`}`);
  if (!ok) failures++;
}

/** `wash dev` builds the component first; until then it answers 404. */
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

await waitForApp();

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
]) {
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

// With a well-formed handle the route calls identity over the host's
// wasmcloud:nats; the local nats-server has no responder, so 503.
const signedIn = await fetch(`${appUrl}/api/v1/projects`, {
  headers: { 'sec-fetch-site': 'same-origin', cookie: '__Host-lf_session=fx-smoke-nobody-0001' },
});
const signedInBody = (await signedIn.json().catch(() => null)) as Envelope;
check(
  'a read route over the real bus without a responder: 503 unavailable',
  signedIn.status === 503 && signedInBody?.error?.code === 'unavailable',
  `${signedIn.status} ${JSON.stringify(signedInBody)}`,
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
 * the component stops reading at the cap and answers 413 all the same.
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

if (failures > 0) {
  console.error(`${failures} smoke check(s) failed`);
  process.exit(1);
}
console.log('smoke: all checks passed');
