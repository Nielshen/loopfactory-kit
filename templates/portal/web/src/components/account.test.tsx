import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { renderConsole } from '../../test/render';
import { afterSignOut } from './sign-out';

const END_SESSION = 'https://login.nordwerk.test/oidc/v1/end_session?client_id=console&post_logout_redirect_uri=https%3A%2F%2Fconsole.nordwerk.test%2F';

/** Opens the account menu and chooses Abmelden. */
async function signOut(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('button', { name: /^Konto: Mara Lindqvist/ }));
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Abmelden' }));
}

/** Answers the logout with `status` and the error `code`, counted in `tries`; everything else as the scenario does. */
const refuseLogout =
  (status: number, code: string, tries = { count: 0 }) =>
  (fetch: FetchLike): FetchLike =>
  async (url, init) => {
    if (init.method === 'POST' && url.endsWith('/auth/logout')) {
      tries.count += 1;
      return new Response(JSON.stringify({ error: { code, message: code, requestId: null } }), { status, headers: { 'content-type': 'application/json' } });
    }
    return fetch(url, init);
  };

describe('Abmelden', () => {
  const assigned: string[] = [];
  const assign = spyOn(window.location, 'assign').mockImplementation((url: string | URL) => {
    assigned.push(String(url));
  });
  afterEach(() => {
    assigned.length = 0;
    assign.mockClear();
  });

  test('the account button is named with the initials it shows', async () => {
    renderConsole('/projekte');
    const button = await screen.findByRole('button', { name: 'Konto: Mara Lindqvist, Kürzel ML' });
    expect(button.textContent).toBe('ML');
  });

  test('posts the logout, drops what the cache held and goes to the end-session page', async () => {
    const user = userEvent.setup();
    const posts: string[] = [];
    const watch =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        if (init.method === 'POST') posts.push(url);
        return fetch(url, init);
      };
    const { runtime } = renderConsole('/projekte', { wrap: watch });
    await screen.findByRole('heading', { name: 'Projekte', level: 1 });
    let cleared = 0;
    runtime.cache.onClear(() => {
      cleared += 1;
    });
    await signOut(user);
    await waitFor(() => expect(assigned).toEqual([END_SESSION]));
    expect(posts).toEqual(['/auth/logout']);
    expect(cleared).toBe(1);
  });

  test('a session that had ended already leaves for the start', async () => {
    const user = userEvent.setup();
    renderConsole('/projekte', { wrap: refuseLogout(401, 'unauthenticated') });
    await signOut(user);
    await waitFor(() => expect(assigned).toEqual(['/']));
  });

  test('a sign-out that failed says so in the status line of the console, which stays; the focus goes to another try', async () => {
    const user = userEvent.setup();
    const tries = { count: 0 };
    renderConsole('/projekte', { wrap: refuseLogout(403, 'forbidden', tries) });
    const status = (await screen.findByRole('heading', { name: 'Projekte', level: 1 })) && document.querySelector('[role="status"]');
    await signOut(user);
    // The same live region, so a screen reader hears the line come.
    const line = await screen.findByText('Nicht abgemeldet · Dafür fehlt dir die Berechtigung.');
    expect(line.closest('[role="status"]') === status).toBe(true);
    const again = screen.getByRole('button', { name: 'Erneut abmelden' });
    await waitFor(() => expect(document.activeElement === again).toBe(true));
    expect(screen.queryByText('Die Konsole lädt …') === null).toBe(true);
    await user.click(again);
    await waitFor(() => expect(tries.count).toBe(2));
    await user.click(await screen.findByRole('button', { name: 'Ausblenden' }));
    await waitFor(() => expect(screen.queryByText(/^Nicht abgemeldet/) === null).toBe(true));
    expect(assigned).toEqual([]);
  });
});

describe('afterSignOut', () => {
  const origin = 'https://console.nordwerk.test';

  test('the end-session page on http or https', () => {
    expect(afterSignOut({ endSessionUrl: END_SESSION }, origin)).toBe(END_SESSION);
    expect(afterSignOut({ endSessionUrl: 'http://127.0.0.1:9000/logout' }, origin)).toBe('http://127.0.0.1:9000/logout');
  });

  test('plain http only on loopback', () => {
    expect(afterSignOut({ endSessionUrl: 'http://login.nordwerk.test/logout' }, origin)).toBe('/');
    expect(afterSignOut({ endSessionUrl: 'http://localhost:9000/logout' }, origin)).toBe('http://localhost:9000/logout');
  });

  test("the console's start without one, or for any other scheme", () => {
    expect(afterSignOut({}, origin)).toBe('/');
    // oxlint-disable-next-line no-script-url -- the point of the test: such a URL is never followed
    expect(afterSignOut({ endSessionUrl: 'javascript:alert(1)' }, origin)).toBe('/');
    expect(afterSignOut({ endSessionUrl: 'data:text/html,x' }, origin)).toBe('/');
  });
});
