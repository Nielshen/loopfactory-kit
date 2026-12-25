/** "Pages behind a sign-in" in the bun-app template's README, its code and its build taken from there. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Auth, AuthError } from '../packages/auth/src/index.ts';
import { alice, Browser, ORIGIN, prepare, setup } from '../packages/auth/src/test-setup.ts';
import { loadWeb, type Web } from '../templates/bun-app/src/kit/web.ts';

prepare();

const TEMPLATE = new URL('../templates/bun-app/', import.meta.url).pathname;
type Handler = (request: Request) => Promise<Response>;
type Guard = (auth: Auth, web: Web, endpoints: Handler, refused: typeof AuthError) => Handler;

let root = '';
let guard: Guard;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'bun-app-web-'));
  const readme = await Bun.file(`${TEMPLATE}README.md`).text();
  const section = readme.slice(readme.indexOf('**Pages behind a sign-in,**'), readme.indexOf('\n## Not here yet'));
  const block = (language: string) => new RegExp(`\`\`\`${language}\n([^]*?)\`\`\``).exec(section)?.[1] ?? '(missing)';
  await Bun.write(join(root, 'guard.ts'), `export default (auth, web, endpoints, AuthError) => {\n${block('ts')}\n};`);
  guard = ((await import(join(root, 'guard.ts'))) as { default: Guard }).default;

  // The example page once more, as a private one beside the public one.
  await cp(`${TEMPLATE}src`, join(root, 'src'), { recursive: true });
  await cp(`${TEMPLATE}src/web`, join(root, 'src/members'), { recursive: true });
  await Bun.write(join(root, 'src/members/styles.css'), 'main { color: teal }');
  const { scripts } = (await Bun.file(`${TEMPLATE}package.json`).json()) as { scripts: Record<string, string> };
  await Bun.write(join(root, 'package.json'), JSON.stringify({ scripts: { build: `${scripts['build']} && ${block('sh').trim()}` } }));
  const build = Bun.spawn([process.execPath, 'run', 'build'], { cwd: root, stdout: 'ignore', stderr: 'pipe' });
  expect([await build.exited, (await new Response(build.stderr).text()).includes('error')]).toEqual([0, false]);
}, 30_000); // Long, for a busy machine: it builds the pages.
afterAll(() => rm(root, { recursive: true, force: true }));

test('a private page and all it loads need the session, a public one needs none', async () => {
  const web = await loadWeb({ dir: join(root, 'dist'), immutable: ['/assets/'], privateFolders: ['/members/'] });
  const world = setup();
  const handle = guard(world.auth, web, async () => Response.json({ error: 'not_found' }, { status: 404 }), AuthError);
  const browser = new Browser(world);
  const open = (path: string, headers?: Record<string, string>) => handle(browser.request(path, headers === undefined ? {} : { headers }));
  const told = async (path: string, headers?: Record<string, string>) => {
    const response = await open(path, headers);
    return [response.status, response.headers.get('location') ?? response.headers.get('cache-control')];
  };

  // What the private page loads lies in its own folder, and nothing of it among the public files.
  const loaded = [...(await Bun.file(join(root, 'dist/members/index.html')).text()).matchAll(/(?:src|href)="([^"]+)"/g)].map(([, path = '']) => path);
  expect(loaded.map((path) => path.replace(/-\w+\./, '.')).toSorted()).toEqual(['/members/assets/index.css', '/members/assets/index.js']);
  for (const path of web.files.filter((each) => !each.startsWith('/members/'))) expect([path, (await (await open(path)).text()).includes('teal')]).toEqual([path, false]);

  const inside = ['/members/', '/members', '/%6dembers/', '/x/../members/', '/members/index.html', ...loaded];
  expect(await told('/')).toEqual([200, 'public, no-cache']);
  for (const path of inside) {
    const [status, location] = await told(path);
    expect([path, status, String(location).startsWith('/auth/login?return_to=%2F')]).toEqual([path, 303, true]);
  }
  expect(await told('/api/missing')).toEqual([404, null]);

  // The way there leads through the sign-in and back to the page.
  const [, login] = await told('/members/?a=1');
  const back = await browser.signIn(alice, String(login));
  expect(`${back.headers.get('location')}${await back.text()}`).toContain('/members/?a=1');
  expect(await told('/members/')).toEqual([200, 'private, no-store']);
  for (const path of loaded) expect([path, ...(await told(path))]).toEqual([path, 200, 'private, no-cache']);
  expect(await told('/members')).toEqual([308, '/members/']);

  // The page's form signs out: its policy and its referrer let the browser send our own origin.
  const page = await open('/members/');
  expect(page.headers.get('content-security-policy')).toContain("form-action 'self'");
  expect(page.headers.get('referrer-policy')).toBe('same-origin');
  const [script = ''] = loaded;
  const known = { 'if-none-match': (await open(script)).headers.get('etag') ?? '' };
  expect((await told(script, known))[0]).toBe(304);
  expect((await browser.open('/auth/logout', { method: 'POST', headers: { origin: ORIGIN } })).status).toBe(200);
  // The browser may still have the file, and is told no longer that it is good.
  expect((await told(script, known))[0]).toBe(303);
  expect((await told('/members/'))[0]).toBe(303);
  // A request that names another origin where a session needs ours is refused, not passed on.
  await browser.signIn();
  expect((await told('/members/', { upgrade: 'websocket', origin: 'https://other.example.com' }))[0]).toBe(403);
});
