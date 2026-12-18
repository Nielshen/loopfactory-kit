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

const index = await fetch(`${appUrl}/`);
const html = await index.text();
check('GET / serves the console', index.status === 200 && html.includes('<div id="root">'), `${index.status}`);
check('GET / is revalidated', index.headers.get('cache-control') === 'no-cache', `${index.headers.get('cache-control')}`);
const csp = index.headers.get('content-security-policy') ?? '';
check('GET / has a CSP', csp.includes("default-src 'self'") && csp.includes("frame-ancestors 'none'"), csp);

const script = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
const asset = script ? await fetch(`${appUrl}${script}`) : undefined;
check(
  'the hashed script is served immutable',
  asset?.status === 200 &&
    (asset.headers.get('cache-control') ?? '').includes('immutable') &&
    (asset.headers.get('content-type') ?? '').startsWith('text/javascript'),
  `${asset?.status} ${asset?.headers.get('cache-control')}`,
);

const route = await fetch(`${appUrl}/projekte/shop/monitoring`);
check('a UI route gets index.html', route.status === 200 && (await route.text()).includes('<div id="root">'));

const stale = await fetch(`${appUrl}/assets/index-gone.js`);
check('a missing hashed asset is 404', stale.status === 404, `${stale.status}`);

const api = await fetch(`${appUrl}/api/v1/session`);
const apiBody = (await api.json().catch(() => null)) as { error?: { code?: string } } | null;
check(
  '/api is reserved: a JSON 404',
  api.status === 404 && apiBody?.error?.code === 'not-found' && api.headers.get('cache-control') === 'no-store',
  `${api.status} ${JSON.stringify(apiBody)}`,
);

const post = await fetch(`${appUrl}/`, { method: 'POST' });
check('files refuse POST', post.status === 405, `${post.status}`);

const big = await fetch(`${appUrl}/api/v1/chat`, { method: 'POST', body: 'x'.repeat(70 * 1024) });
check(
  'an oversized body is refused, with the CSP',
  big.status === 413 && (big.headers.get('content-security-policy') ?? '') === csp,
  `${big.status}`,
);

if (failures > 0) {
  console.error(`${failures} smoke check(s) failed`);
  process.exit(1);
}
console.log('smoke: all checks passed');
