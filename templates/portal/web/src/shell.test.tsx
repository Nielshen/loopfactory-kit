import { describe, expect, test } from 'bun:test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BRAND } from '@/brand';
import type { FetchLike } from '@/dev/fixture-fetch';
import { a11yViolations, demoAccount, renderConsole, withFeatures, type DemoUser } from '../test/render';

const DEMO = ['chat', 'offen', 'projects', 'monitoring'];

const topLinks = async () => {
  const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
  return within(nav)
    .getAllByRole('link')
    .map((l) => l.textContent?.replace(/\d+$/, ''))
    .filter((t) => t !== BRAND.name);
};

/** Waits until the session is there, so a missing element means hidden, not still loading. */
const signedIn = async (name: string) => screen.findByRole('button', { name: new RegExp(`^Konto: ${name}, Kürzel `) });

const as = (user: DemoUser) => ({ overrides: demoAccount(user) });

describe('Navigation by feature', () => {
  test('the demo session switches on Chat and Projekte; Verwaltung has nothing, so there is no gear', async () => {
    renderConsole('/chat');
    await signedIn('Mara Lindqvist');
    expect(await topLinks()).toEqual(['Chat', 'Projekte']);
    expect(screen.queryByRole('button', { name: 'Verwaltung' })).toBeNull();
  });

  test('a feature-off entry is absent from navigation and routes', async () => {
    const view = renderConsole('/projekte', { overrides: withFeatures(['chat', 'offen']) });
    await signedIn('Mara Lindqvist');
    expect(await topLinks()).toEqual(['Chat']);
    expect(await screen.findByRole('heading', { name: 'Nicht gefunden', level: 1 })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Projekte', level: 1 })).toBeNull();
    view.unmount();

    // A module, an extension and the Verwaltung entries: there only while their feature is.
    for (const [hash, heading] of [
      ['/dateien', 'Dateien'],
      ['/bestellungen', 'Bestellungen'],
      ['/verwaltung/kosten', 'Kosten'],
    ] as const) {
      const off = renderConsole(hash);
      expect(await screen.findByRole('heading', { name: 'Nicht gefunden', level: 1 })).toBeTruthy();
      expect(screen.queryByRole('link', { name: new RegExp(`^${heading}`) })).toBeNull();
      off.unmount();
    }
  });

  test('a switched-on extension and module show their empty state and where they come from', async () => {
    const user = userEvent.setup();
    const ext = renderConsole('/bestellungen', { overrides: withFeatures([...DEMO, 'shop.orders']) });
    expect(await screen.findByRole('heading', { name: 'Bestellungen', level: 1 })).toBeTruthy();
    expect(screen.getByText('Erweiterung der App shop')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Bestellungen/ }).getAttribute('aria-current')).toBe('page');
    ext.unmount();
    renderConsole('/chat', { overrides: withFeatures([...DEMO, 'costs', 'secrets', 'team', 'ai-models']) });
    await user.click(await screen.findByRole('button', { name: 'Verwaltung' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Kosten', 'Secrets', 'Team & Zugriff', 'KI-Modelle']);
    await user.click(within(menu).getByRole('menuitem', { name: 'KI-Modelle' }));
    expect(await screen.findByRole('heading', { name: 'KI-Modelle', level: 1 })).toBeTruthy();
    expect(screen.getByText('Modul')).toBeTruthy();
  });

  test('the account menu shows who is signed in, the organisation and the role', async () => {
    const user = userEvent.setup();
    renderConsole('/chat', as('jonas'));
    await user.click(await signedIn('Jonas Falk'));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('jonas@nordwerk.test')).toBeTruthy();
    expect(within(menu).getByText('Nordwerk')).toBeTruthy();
    expect(within(menu).getByText('Entwickler', { selector: 'dd' })).toBeTruthy();
  });

  test('without a session the console says so and offers the sign-in, keeping the place', async () => {
    const unauthenticated: FetchLike = async () =>
      new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'no session', requestId: 'r' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    renderConsole('/projekte/shop', { wrap: () => unauthenticated });
    expect(await screen.findByRole('heading', { name: 'Nicht angemeldet', level: 1 })).toBeTruthy();
    const login = screen.getByRole('link', { name: 'Anmelden ↗' }).getAttribute('href') ?? '';
    expect(decodeURIComponent(login)).toEndWith('/projekte/shop');
  });
});

describe('The session in another tab', () => {
  test('window focus reloads the session; another user there clears what this tab showed', async () => {
    let user: DemoUser = 'mara';
    const reads: string[] = [];
    const wrap =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        reads.push(url);
        if (url === '/api/v1/session' && user !== 'mara') {
          return new Response(JSON.stringify(demoAccount(user)['session']), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return fetch(url, init);
      };
    renderConsole('/chat', { wrap });
    await signedIn('Mara Lindqvist');
    await screen.findByRole('heading', { name: 'Offen', level: 1 });
    const offenReads = () => reads.filter((url) => url === '/api/v1/offen').length;
    const before = offenReads();

    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(reads.filter((url) => url === '/api/v1/session')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Konto: Mara Lindqvist, Kürzel ML' })).toBeTruthy();

    user = 'lea';
    window.dispatchEvent(new Event('focus'));
    expect(await signedIn('Lea Kranz')).toBeTruthy();
    // The cache was cleared on the other user, so Offen was read again for her.
    await waitFor(() => expect(offenReads()).toBeGreaterThan(before));
  });
});

describe('Roles, from the session', () => {
  test('a reader reads the channels but has no composer', async () => {
    renderConsole('/chat/mara-b2b', as('lea'));
    await signedIn('Lea Kranz');
    expect(await screen.findByText('Nur lesen: deine Rolle schreibt nicht in Kanäle.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: /Nachricht an/ })).toBeNull();
    expect(await screen.findByText('Wo ist das Limit für Freigaben definiert?')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /^Antworten/ })).toHaveLength(0);
  });

  test('a customer gets no platform: the server leaves it out of the projects', async () => {
    renderConsole('/projekte', as('jonas'));
    await signedIn('Jonas Falk');
    await screen.findByRole('heading', { name: 'Apps · 3' });
    expect(screen.queryByRole('heading', { name: 'Plattform' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Loopfactory-Plattform' })).toBeNull();
  });
});

describe('Auf einen Blick', () => {
  test('apps, alerts, deploys and owner tasks above Offen, without a click', async () => {
    renderConsole('/chat');
    const glance = await screen.findByRole('region', { name: 'Auf einen Blick' });
    expect(within(glance).getByText('Heute 4 Deploys, alle grün')).toBeTruthy();
    expect(within(within(glance).getByRole('region', { name: 'Apps ↗' })).getByText('1 Störung')).toBeTruthy();
    const alerts = within(glance).getByRole('region', { name: 'Alarme ↗' });
    expect(within(alerts).getByText('3 offen')).toBeTruthy();
    // The worst alert is the one named, and the tile opens its numbers.
    expect(within(alerts).getByText('Shop: Checkout langsam')).toBeTruthy();
    expect(within(alerts).getByRole('link').getAttribute('href')).toBe('/projekte/shop/monitoring?env=prod#alert-fx-da-1');
    expect(within(within(glance).getByRole('region', { name: 'Aufgaben' })).getByText('1 überfällig')).toBeTruthy();
  });

  test('is not shown without the projects feature', async () => {
    renderConsole('/chat', { overrides: withFeatures(['chat', 'offen']) });
    await screen.findByRole('heading', { name: 'Offen', level: 1 });
    expect(screen.queryByRole('region', { name: 'Auf einen Blick' })).toBeNull();
  });
});

describe('Keyboard', () => {
  test('the first Tab reaches the skip link, which moves focus to the screen', async () => {
    const user = userEvent.setup();
    renderConsole('/projekte');
    await screen.findByRole('heading', { name: 'Projekte', level: 1 });
    await user.tab();
    const skip = screen.getByRole('link', { name: 'Zum Inhalt springen' });
    expect(document.activeElement).toBe(skip);
    await user.keyboard('{Enter}');
    expect(document.activeElement?.id).toBe('inhalt');
    expect(document.activeElement?.querySelector('main')).toBeTruthy();
  });

  test('Verwaltung opens with Enter, arrows move, Enter follows the entry', async () => {
    const user = userEvent.setup();
    renderConsole('/chat', { overrides: withFeatures([...DEMO, 'costs', 'secrets', 'team']) });
    const gear = await screen.findByRole('button', { name: 'Verwaltung' });
    gear.focus();
    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement?.textContent).toMatch(/^Secrets/);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.pathname).toBe('/verwaltung/secrets'));
    expect(await screen.findByRole('heading', { name: 'Secrets', level: 1 })).toBeTruthy();
  });

  test('the theme is chosen in the account menu by keyboard and remembered', async () => {
    const user = userEvent.setup();
    renderConsole('/chat');
    (await signedIn('Mara Lindqvist')).focus();
    await user.keyboard('{Enter}');
    const dark = await screen.findByRole('menuitemradio', { name: 'Dunkel' });
    while (document.activeElement !== dark) await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(window.localStorage.getItem('loopfactory.theme')).toBe('dark');
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitemradio', { name: 'System' }));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.classList.contains('light')).toBe(false);
  });
});

describe('Accessibility of the shell', () => {
  for (const [hash, user] of [
    ['/chat', 'mara'],
    ['/chat', 'jonas'],
    ['/chat/mara-b2b', 'lea'],
    ['/projekte', 'lea'],
    ['/projekte/plattform', 'mara'],
  ] as const) {
    test(`no axe violations on ${hash} as ${user}`, async () => {
      renderConsole(hash, as(user));
      await screen.findByRole('heading', { level: 1 });
      await waitFor(() => expect(screen.queryByText('Lädt …')).toBeNull());
      expect(await a11yViolations()).toEqual([]);
    }, 20_000);
  }
});
