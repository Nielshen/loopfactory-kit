import { describe, expect, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BRAND } from '@/brand';
import type { FetchLike } from '@/dev/fixture-fetch';
import { ariaSnapshot } from '../test/aria';
import { a11yViolations, renderConsole, withFeatures } from '../test/render';
import { navigate } from './router';

const DEMO = ['chat', 'offen', 'projects', 'monitoring'];

const unauthenticated = () =>
  new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'no session', requestId: 'r' } }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });

/** The fixture responder behind a sign-in: 401 until `signIn()`. */
function behindLogin() {
  let signedIn = false;
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) =>
      signedIn ? fetch(url, init) : unauthenticated();
  return { wrap, signIn: () => (signedIn = true) };
}

/** What the server does with `/auth/login?return_to=`: after the callback, the browser loads that path. */
function returnToOf(link: HTMLElement): string {
  const url = new URL(link.getAttribute('href') ?? '', window.location.origin);
  expect(url.pathname).toBe('/auth/login');
  return url.searchParams.get('return_to') ?? '';
}

describe('A deep link through the login', () => {
  test('a project tab with its query and anchor survives the sign-in', async () => {
    const login = behindLogin();
    const before = renderConsole('/projekte/shop/monitoring?range=7d#http_p95', { wrap: login.wrap });
    const link = await screen.findByRole('link', { name: 'Anmelden ↗' });
    const returnTo = returnToOf(link);
    expect(returnTo).toBe('/projekte/shop/monitoring?range=7d#http_p95');
    before.unmount();

    login.signIn();
    renderConsole(returnTo, { wrap: login.wrap });
    expect(await screen.findByRole('heading', { name: 'Shop', level: 1 })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Monitoring' }).getAttribute('aria-current')).toBe('page');
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(returnTo);
  });

  test('a message in a channel survives it, with the question to ask', async () => {
    const login = behindLogin();
    const before = renderConsole('/chat/mara-b2b/m-mara-b2b-5?frage=Wann%20kommt%20das%20Limit%3F', { wrap: login.wrap });
    const returnTo = returnToOf(await screen.findByRole('link', { name: 'Anmelden ↗' }));
    before.unmount();

    login.signIn();
    renderConsole(returnTo, { wrap: login.wrap });
    expect(await screen.findByRole('textbox', { name: /Nachricht an/ })).toHaveProperty('value', 'Wann kommt das Limit?');
    await waitFor(() => expect(document.getElementById('msg-m-mara-b2b-5')?.className).toContain('bg-accent'));
  });

  test('a session that ends while in use asks for the sign-in in a dialog, back to where the user is now', async () => {
    let expired = false;
    const wrap =
      (fetch: FetchLike): FetchLike =>
      async (url, init) =>
        expired ? unauthenticated() : fetch(url, init);
    renderConsole('/chat', { wrap });
    await screen.findByRole('heading', { name: 'Offen', level: 1 });
    act(() => navigate('/projekte/lager'));
    await screen.findByRole('heading', { name: 'Lager', level: 1 });
    expired = true;
    // The session is read again on focus; now it has ended.
    act(() => window.dispatchEvent(new Event('focus')));
    const dialog = await screen.findByRole('dialog', { name: 'Sitzung abgelaufen' });
    // The console stays under it: no redirect in the middle of typing.
    expect(screen.getByRole('navigation', { name: 'Hauptnavigation' })).toBeTruthy();
    expect(returnToOf(within(dialog).getByRole('link', { name: 'Neu anmelden' }))).toBe('/projekte/lager');
  });

  test('a return_to the server would refuse is never offered', async () => {
    const login = behindLogin();
    // A path with two leading slashes would be another host as a return_to.
    renderConsole(`${window.location.origin}//evil.test/x`, { wrap: login.wrap });
    expect(window.location.pathname).toBe('//evil.test/x');
    expect(returnToOf(await screen.findByRole('link', { name: 'Anmelden ↗' }))).toBe('/');
  });
});

describe('Paths', () => {
  test('the root goes to the start and Back does not return to it', async () => {
    renderConsole('/');
    await waitFor(() => expect(window.location.pathname).toBe('/chat'));
    expect(await screen.findByRole('heading', { name: 'Offen', level: 1 })).toBeTruthy();
  });

  test('/chat/offen is Offen; Back and Forward move between screens', async () => {
    renderConsole('/chat/offen');
    expect(await screen.findByRole('heading', { name: 'Offen', level: 1 })).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: /^Projekte/ }));
    expect(await screen.findByRole('heading', { name: 'Projekte', level: 1 })).toBeTruthy();
    expect(window.location.pathname).toBe('/projekte');
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/chat/offen'));
    expect(await screen.findByRole('heading', { name: 'Offen', level: 1 })).toBeTruthy();
  });

  test('an old hash link opens its path', async () => {
    renderConsole('/#/projekte/shop/monitoring');
    expect(await screen.findByRole('heading', { name: 'Shop', level: 1 })).toBeTruthy();
    expect(window.location.pathname).toBe('/projekte/shop/monitoring');
    expect(window.location.hash).toBe('');
  });

  test('/chat/offen without the offen feature is not found', async () => {
    renderConsole('/chat/offen', { overrides: withFeatures(['chat']) });
    expect(await screen.findByRole('heading', { name: 'Nicht gefunden', level: 1 })).toBeTruthy();
  });
});

describe('Keyboard only', () => {
  test('skip link, g p, the palette, [ and ], g o and g c, without a pointer', async () => {
    const user = userEvent.setup();
    renderConsole('/chat/mara-b2b');
    await screen.findByText('Wo ist das Limit für Freigaben definiert?');
    // The first Tab is the skip link; Enter puts focus on the screen.
    await user.tab();
    expect(document.activeElement?.textContent).toBe('Zum Inhalt springen');
    await user.keyboard('{Enter}');
    expect(document.activeElement?.id).toBe('inhalt');

    await user.keyboard('gp');
    expect(await screen.findByRole('heading', { name: 'Projekte', level: 1 })).toBeTruthy();
    expect(window.location.pathname).toBe('/projekte');
    expect(document.activeElement?.id).toBe('inhalt');

    await user.keyboard('{Control>}k{/Control}');
    await user.type(await screen.findByRole('combobox', { name: 'Gehe zu' }), 'lager');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Lager', level: 1 })).toBeTruthy();
    expect(window.location.pathname).toBe('/projekte/lager');

    await user.keyboard(']');
    await waitFor(() => expect(window.location.pathname).toBe('/projekte/lager/monitoring'));
    await user.keyboard(']');
    await waitFor(() => expect(window.location.pathname).toBe('/projekte/lager'));
    await user.keyboard('[[');
    await waitFor(() => expect(window.location.pathname).toBe('/projekte/lager/monitoring'));

    await user.keyboard('go');
    expect(await screen.findByRole('heading', { name: 'Offen', level: 1 })).toBeTruthy();
    expect(window.location.pathname).toBe('/chat/offen');

    // g c: back to the channel the user was in last.
    await user.keyboard('gc');
    await waitFor(() => expect(window.location.pathname).toBe('/chat/mara-b2b'));
    // From the screen, Tab goes on into it, not back to the navigation.
    await user.tab();
    expect(screen.getByRole('navigation', { name: 'Hauptnavigation' }).contains(document.activeElement)).toBe(false);
  });

  test('a link that leaves with its focus hands focus to the screen', async () => {
    const user = userEvent.setup();
    renderConsole('/projekte');
    const link = (await screen.findAllByRole('link', { name: /^# lager/ }))[0];
    if (link === undefined) throw new Error('no channel link');
    link.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.pathname).toBe('/chat/lager'));
    await waitFor(() => expect(document.activeElement?.id).toBe('inhalt'));
  });
});

describe('The shell', () => {
  test('its ARIA snapshot: skip link first, the navigation, the screen', async () => {
    renderConsole('/projekte', { overrides: withFeatures([...DEMO, 'team', 'costs']) });
    await screen.findByRole('heading', { name: 'Projekte', level: 1 });
    await waitFor(() => expect(within(screen.getByRole('navigation', { name: 'Hauptnavigation' })).getByRole('link', { name: /^Chat/ }).textContent).toBe('Chat5'));
    expect(ariaSnapshot(document.body, { skip: { '#inhalt': 'screen' } })).toBe(
      [
        '- link "Zum Inhalt springen"',
        '- status',
        '- navigation "Hauptnavigation"',
        `  - link "${BRAND.name}: zum Start"`,
        '  - link "Chat5"',
        '  - link "Projekte" [current=page]',
        '  - button "Gehe zu …"',
        '  - button "Verwaltung" [expanded=false]',
        '  - button "Konto: Mara Lindqvist, Kürzel ML" [expanded=false]',
        '- screen',
      ].join('\n'),
    );
  });

  test('has no axe violations with the shortcut overview open', async () => {
    const user = userEvent.setup();
    renderConsole('/projekte/shop');
    await screen.findByRole('heading', { name: 'Shop', level: 1 });
    await user.keyboard('?');
    await screen.findByRole('dialog', { name: 'Tastenkürzel' });
    expect(await a11yViolations()).toEqual([]);
  }, 20_000);
});
