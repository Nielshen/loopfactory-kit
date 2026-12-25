/** "Pages behind a sign-in" in the bun-app template's README: the sign-in package in front of the template's web files. */
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthError } from '../packages/auth/src/index.ts';
import { alice, Browser, ORIGIN, prepare, setup } from '../packages/auth/src/test-setup.ts';
import { loadWeb } from '../templates/bun-app/src/kit/web.ts';

prepare();

test('public pages need no session, every other file does, however its address is written', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bun-app-web-'));
  try {
    for (const path of ['index.html', 'about.html', 'members/index.html', 'assets/main.css', 'new.txt']) await Bun.write(join(dir, path), path);
    const web = await loadWeb({ dir });
    const world = setup();
    const { auth } = world;
    const endpoints = async () => Response.json({ error: 'not_found' }, { status: 404 });

    // As in the README.
    const PUBLIC = new Set(['/index.html', '/404.html']);
    const isPublic = (path: string) => PUBLIC.has(path) || path.startsWith('/assets/');
    const handle = async (request: Request): Promise<Response> => {
      const answer = await auth.handle(request);
      if (answer !== undefined) return answer;
      const found = web.find(request);
      if (found === undefined) return endpoints();
      if (isPublic(found.path)) return found.response();
      try {
        if ((await auth.session(request)) !== undefined) return found.response('private');
      } catch (error) {
        if (error instanceof AuthError) return error.response();
        throw error;
      }
      const { pathname, search } = new URL(request.url);
      return Response.redirect(`/auth/login?return_to=${encodeURIComponent(pathname + search)}`, 303);
    };

    const browser = new Browser(world);
    const open = async (path: string) => {
      const response = await handle(browser.request(path));
      return [response.status, response.headers.get('location') ?? response.headers.get('cache-control')];
    };
    const inside = ['/about.html', '/%61bout.html', '/members/', '/members', '/%6dembers/', '/x/../members/', '/new.txt'];
    for (const path of ['/', '/assets/main.css']) expect([path, ...(await open(path))]).toEqual([path, 200, 'public, no-cache']);
    for (const path of inside) {
      const [status, location] = await open(path);
      expect([path, status, String(location).startsWith('/auth/login?return_to=%2F')]).toEqual([path, 303, true]);
    }
    expect(await open('/api/missing')).toEqual([404, null]);

    // The way there leads through the sign-in and back to the page.
    const [, login] = await open('/about.html?a=1');
    const back = await browser.signIn(alice, String(login));
    expect(`${back.headers.get('location')}${await back.text()}`).toContain('/about.html?a=1');
    expect(await open('/about.html')).toEqual([200, 'private, no-cache']);
    expect(await open('/members')).toEqual([308, '/members/']);

    // The page's form signs out: its policy and its referrer let the browser send our own origin.
    const page = await handle(browser.request('/'));
    expect(page.headers.get('content-security-policy')).toContain("form-action 'self'");
    expect(page.headers.get('referrer-policy')).toBe('same-origin');
    expect((await browser.open('/auth/logout', { method: 'POST', headers: { origin: ORIGIN } })).status).toBe(200);
    expect((await open('/about.html'))[0]).toBe(303);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
