import { BEFORE_SIGN_IN, expect, test } from '../fixtures.ts';

/**
 * AC-1: signing in goes through the hosted login and lands on the path I
 * asked for; signing out ends the session. The browser holds one
 * `HttpOnly` `__Host-` cookie and no token.
 */
test('AC-1: the sign-in lands on the path asked for, holds one HttpOnly __Host- cookie and no token; the sign-out ends the session', async ({ page, context, guard }) => {
  const login = process.env['LOGIN_ORIGIN'] ?? '';
  const asked = '/projekte/shop/monitoring?env=dev';
  guard.allow('console', BEFORE_SIGN_IN.pattern, BEFORE_SIGN_IN.why);

  await page.goto(asked);
  await expect(page.getByRole('heading', { level: 1, name: 'Nicht angemeldet' })).toBeVisible();
  await guard.axe('signed out');
  await page.getByRole('link', { name: /^Anmelden/ }).click();
  await page.waitForURL((url) => url.origin === login);
  await page.getByRole('group', { name: 'Anmelden als' }).getByRole('button').first().click();
  await page.waitForURL((url) => url.origin !== login);
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(asked);
  await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Umgebung' }).getByRole('button', { name: 'dev' })).toHaveAttribute('aria-pressed', 'true');

  // One cookie for the console, the session's: HttpOnly, Secure, __Host-.
  const app = new URL(page.url());
  const cookies = (await context.cookies(app.origin)).filter((c) => c.domain === app.hostname);
  expect(cookies.map((c) => c.name)).toEqual(['__Host-lf_session']);
  const [session] = cookies;
  expect(session?.httpOnly).toBe(true);
  expect(session?.secure).toBe(true);
  expect(session?.path).toBe('/');
  expect(session?.sameSite).not.toBe('None');
  // Nothing the page can read holds it, or any token.
  const readable = await page.evaluate(() => ({
    cookie: document.cookie,
    stored: [localStorage, sessionStorage].flatMap((store) => Object.keys(store).map((key) => `${key}=${store.getItem(key) ?? ''}`)),
  }));
  expect(readable.cookie).toBe('');
  const handle = session?.value ?? '(none)';
  for (const entry of readable.stored) {
    expect(entry, 'no session handle in storage').not.toContain(handle);
    expect(entry, 'no JWT in storage').not.toMatch(/eyJ[\w-]+\.[\w-]+\./);
    expect(entry, 'no token in storage').not.toMatch(/token|bearer/i);
  }

  // Sign out through the account menu: the console posts /auth/logout and
  // goes on to the provider's end-session page.
  await page.getByRole('button', { name: /^Konto: / }).click();
  await expect(page.getByRole('menuitem', { name: 'Abmelden' })).toBeVisible();
  const loggedOut = page.waitForResponse((response) => new URL(response.url()).pathname === '/auth/logout' && response.request().method() === 'POST');
  await page.getByRole('menuitem', { name: 'Abmelden' }).click();
  const out = await loggedOut;
  expect(out.status()).toBe(200);
  await page.waitForURL(`${login}/logout`);
  await expect(page.getByRole('heading', { level: 1, name: 'Abgemeldet' })).toBeVisible();
  expect((await context.cookies(app.origin)).filter((c) => c.domain === app.hostname)).toEqual([]);
  // The handle is dead at identity, not only gone from the browser.
  const after = await page.request.get(`${app.origin}/api/v1/session`, {
    headers: { 'sec-fetch-site': 'same-origin', cookie: `${session?.name}=${handle}` },
  });
  expect(after.status()).toBe(401);
  await page.getByRole('link', { name: 'Zur Konsole' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Nicht angemeldet' })).toBeVisible();
});
