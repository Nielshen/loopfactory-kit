/**
 * End-to-end smoke test of the built component under `wash dev`, against a
 * local `nats-server -js`. No cluster. Run it through `test/smoke.sh`, which
 * starts both; or by hand once they run:
 *
 *   bun test/smoke.ts [app-url] [nats-host:port]
 *
 * test/platform.ts plays the platform's part: the `notes` bucket the app
 * names in app.toml, and `greeter.greet` answered as the app `greeter` would.
 */

import { playPlatform, waitForApp } from './platform.ts';

const appUrl = process.argv[2] ?? 'http://127.0.0.1:8000';

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${detail}`}`);
  if (!ok) failures++;
}

const nats = await playPlatform(process.argv[3] ?? '127.0.0.1:4222');

await waitForApp(appUrl);

const index = await fetch(`${appUrl}/`);
const html = await index.text();
check('GET / serves the frontend', index.status === 200 && html.includes('<div id="root">'), `${index.status}`);
check('GET / has a CSP', (index.headers.get('content-security-policy') ?? '').includes("default-src 'self'"));

const script = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
const asset = script ? await fetch(`${appUrl}${script}`) : undefined;
check(
  'the hashed script is served immutable',
  asset?.status === 200 && (asset.headers.get('cache-control') ?? '').includes('immutable'),
  `${asset?.status}`,
);

const route = await fetch(`${appUrl}/some/app/route`);
check('an app route gets index.html', route.status === 200 && (await route.text()).includes('<div id="root">'));

const hello = (await (await fetch(`${appUrl}/api/hello`)).json()) as { message?: string };
check('GET /api/hello reads wasi:config', hello.message === 'Hello from wash dev, world', JSON.stringify(hello));

const id = `smoke-${Date.now()}`;
const put = await fetch(`${appUrl}/api/notes/${id}`, { method: 'PUT', body: JSON.stringify({ text: 'from the smoke test' }) });
check('PUT a note into KV', put.status === 200, `${put.status} ${await put.text()}`);
const got = await fetch(`${appUrl}/api/notes/${id}`);
const note = (await got.json()) as { text?: string };
check('GET the note back from KV', got.status === 200 && note.text === 'from the smoke test', JSON.stringify(note));
const once = `smoke-once-${Date.now()}`;
const create = () =>
  fetch(`${appUrl}/api/notes/${once}`, { method: 'POST', body: JSON.stringify({ text: 'created once' }) });
const first = await create();
check('POST a new note creates it in KV', first.status === 201, `${first.status} ${await first.text()}`);
const again = await create();
check('POST the same note again is 409', again.status === 409, `${again.status} ${await again.text()}`);
const missing = await fetch(`${appUrl}/api/notes/not-there-${Date.now()}`);
check('a missing note is 404', missing.status === 404, `${missing.status}`);

const greet = await fetch(`${appUrl}/api/greet`, { method: 'POST', body: JSON.stringify({ name: 'Ada' }) });
const greeting = (await greet.json()) as { reply?: { greeting?: string } };
check('POST /api/greet does NATS request/reply', greeting.reply?.greeting === 'Hi Ada', JSON.stringify(greeting));
const wide = await fetch(`${appUrl}/api/greet`, { method: 'POST', body: JSON.stringify({ name: 'Zoë 🙂' }) });
const wideGreeting = (await wide.json()) as { reply?: { greeting?: string } };
check('a non-ASCII name survives the NATS round trip', wideGreeting.reply?.greeting === 'Hi Zoë 🙂', JSON.stringify(wideGreeting));

const big = await fetch(`${appUrl}/api/notes/big`, { method: 'PUT', body: 'x'.repeat(70 * 1024) });
check('an oversized body is refused', big.status === 413, `${big.status}`);
const chunk = new TextEncoder().encode('x'.repeat(10 * 1024));
const stream = new ReadableStream<Uint8Array>({
  start(controller) {
    for (let i = 0; i < 7; i++) controller.enqueue(chunk);
    controller.close();
  },
});
const chunked = await fetch(`${appUrl}/api/notes/big`, { method: 'PUT', body: stream });
check('an oversized body without a length is refused', chunked.status === 413, `${chunked.status}`);

nats.close();
if (failures > 0) {
  console.error(`${failures} smoke check(s) failed`);
  process.exit(1);
}
console.log('smoke: all checks passed');
