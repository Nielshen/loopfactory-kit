import { describe, expect, test } from 'bun:test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { a11yViolations, renderConsole } from '../test/render';

const topLinks = async () => {
  const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
  return within(nav)
    .getAllByRole('link')
    .map((l) => l.textContent?.replace(/\d+$/, ''))
    .filter((t) => t !== 'loopfactory');
};

/** Waits until the session is there, so a missing element means hidden by role, not still loading. */
const signedIn = async (name: string) => screen.findByRole('button', { name: `Konto: ${name}` });

const verwaltung = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Verwaltung' }));
  const menu = await screen.findByRole('menu');
  return within(menu)
    .getAllByRole('menuitem')
    .map((i) => i.textContent?.replace(/[\d.,€\s]+$/u, '').trim());
};

describe('Navigation by role', () => {
  test('top: Chat · Projekte plus the switched-on extension, the same for every role', async () => {
    for (const as of ['mara', 'lea'] as const) {
      const view = renderConsole('#/chat', as);
      await screen.findByRole('heading', { name: 'Offen', level: 1 });
      expect(await topLinks()).toEqual(['Chat', 'Projekte', 'Bestellungen']);
      view.unmount();
    }
  }, 15_000);

  test('Verwaltung holds what the role may see', async () => {
    const user = userEvent.setup();
    const cases = { mara: ['Kosten', 'Secrets', 'Team & Zugriff', 'KI-Modelle'], jonas: ['Secrets', 'Team & Zugriff'], lea: ['Team & Zugriff'] };
    for (const [as, expected] of Object.entries(cases) as ['mara' | 'jonas' | 'lea', string[]][]) {
      const view = renderConsole('#/chat', as);
      await screen.findByRole('heading', { name: 'Offen', level: 1 });
      await waitFor(async () => expect(await verwaltung(user)).toEqual(expected));
      await user.keyboard('{Escape}');
      view.unmount();
    }
  }, 15_000);

  test('a page the role does not cover says so instead of showing it', async () => {
    renderConsole('#/verwaltung/kosten', 'lea');
    expect(await screen.findByText('Kein Zugriff')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Deine Rolle sieht Kosten nicht.' })).toBeTruthy();
    expect(screen.queryByText('Dieser Monat')).toBeNull();
  });

  test('the account menu shows who is signed in, the organization and the role', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat', 'jonas');
    await user.click(await screen.findByRole('button', { name: 'Konto: Jonas Falk' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('jonas@nordwerk.test')).toBeTruthy();
    expect(within(menu).getByText('Nordwerk')).toBeTruthy();
    expect(within(menu).getByText('Entwickler', { selector: 'dd' })).toBeTruthy();
  });

  test('switching the sample account changes what is visible', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    expect(await screen.findByRole('region', { name: /Kosten/ })).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Konto: Mara Lindqvist' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /Lea Kranz/ }));
    expect(await signedIn('Lea Kranz')).toBeTruthy();
    await screen.findByRole('region', { name: 'Apps ↗' });
    expect(screen.queryByRole('region', { name: /Kosten/ })).toBeNull();
  });
});

describe('The platform by role', () => {
  test('platform admins get its five tabs; a customer a read-only status with maintenance notices', async () => {
    const admin = renderConsole('#/projekte/plattform/sicherheit');
    expect(await screen.findByRole('navigation', { name: 'Projekt' })).toBeTruthy();
    admin.unmount();

    renderConsole('#/projekte/plattform/sicherheit', 'jonas');
    expect(await screen.findByText('nur lesen')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Projekt' })).toBeNull();
    const notices = await screen.findByRole('list', { name: 'Wartungshinweise' });
    expect(within(notices).getByText('Wartung Do 06:00')).toBeTruthy();
    expect(screen.queryByText('Knoten')).toBeNull();
  });

  test('a customer’s Offen has no platform items and its channel is read-only', async () => {
    renderConsole('#/chat', 'jonas');
    await screen.findByRole('heading', { name: 'Offen', level: 1 });
    expect(screen.queryByText('Kubernetes 1.36.8 → 1.37.0')).toBeNull();
    expect(screen.queryByText('worker-2 · Speicher 86 %')).toBeNull();
    window.location.hash = '#/chat/plattform';
    expect(await screen.findByText('Nur lesen: Status und Wartungshinweise der Plattform.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: /Nachricht an/ })).toBeNull();
  });

  test('Projekte shows customers the platform as status, not as clusters', async () => {
    renderConsole('#/projekte', 'lea');
    await signedIn('Lea Kranz');
    const platform = (await screen.findByRole('heading', { name: 'Loopfactory-Plattform' })).closest('article') as HTMLElement;
    expect(within(platform).getByText('nur lesen')).toBeTruthy();
    expect(within(platform).queryByText(/Knoten/)).toBeNull();
    expect(screen.queryByRole('button', { name: '+ Neue App' })).toBeNull();
  });
});

describe('Buttons that change things by role', () => {
  test('Ausrollen and + Neue App only for roles that deploy', async () => {
    const dev = renderConsole('#/projekte/mara-b2b', 'jonas');
    const prod = await screen.findByRole('article', { name: /^prod:/ });
    expect(await within(prod).findByRole('button', { name: 'Ausrollen' })).toBeTruthy();
    dev.unmount();
    renderConsole('#/projekte/mara-b2b', 'lea');
    await signedIn('Lea Kranz');
    const readOnly = await screen.findByRole('article', { name: /^prod:/ });
    expect(within(readOnly).queryByRole('button', { name: 'Ausrollen' })).toBeNull();
    expect(within(readOnly).getByRole('button', { name: 'Diff' })).toBeTruthy();
  });

  test('a reader cannot share docs, decide tracked changes or file issues from Monitoring', async () => {
    const reader = renderConsole('#/projekte/mara-b2b/docs', 'lea');
    await signedIn('Lea Kranz');
    const margin = await screen.findByRole('complementary', { name: 'Kommentare am Rand' });
    expect(within(margin).queryByRole('button', { name: 'Annehmen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Für alle freigeben' })).toBeNull();
    expect(screen.queryByRole('button', { name: '+ Präsentation' })).toBeNull();
    reader.unmount();
    renderConsole('#/projekte/mara-b2b/monitoring', 'lea');
    await signedIn('Lea Kranz');
    const alerts = await screen.findByRole('region', { name: 'Alarme' });
    expect(within(alerts).getByText('Freigabe-Mails verzögert · p95 4 min')).toBeTruthy();
    expect(within(alerts).queryByRole('button', { name: '→ Issue' })).toBeNull();
  });

  test('Sicherheit hides secrets and the audit export from a reader', async () => {
    renderConsole('#/projekte/mara-b2b/sicherheit', 'lea');
    await signedIn('Lea Kranz');
    await screen.findByRole('region', { name: 'Zugriff' });
    expect(screen.queryByRole('region', { name: 'Secrets' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export für Audit' })).toBeNull();
  });

  test('Team & Zugriff: everyone sees who has access, only admins change it', async () => {
    const owner = renderConsole('#/verwaltung/team');
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('rowheader', { name: /Kai Brandt/ })).toBeTruthy();
    expect(await screen.findByRole('button', { name: '+ Einladen' })).toBeTruthy();
    expect(within(screen.getByRole('row', { name: /Kai Brandt/ })).getByRole('button', { name: 'Reduzieren' })).toBeTruthy();
    expect(within(screen.getByRole('row', { name: /Jonas Falk/ })).queryByRole('button', { name: 'Reduzieren' })).toBeNull();
    owner.unmount();
    renderConsole('#/verwaltung/team', 'lea');
    await signedIn('Lea Kranz');
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: '+ Einladen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reduzieren' })).toBeNull();
    expect(screen.getByText('Ändern können Owner und Admins.')).toBeTruthy();
  });
});

describe('Auf einen Blick', () => {
  test('apps, agents, alerts and costs above Offen, without a click', async () => {
    renderConsole('#/chat');
    const glance = await screen.findByRole('region', { name: 'Auf einen Blick' });
    expect(within(glance).getByText('Heute 12 Deploys, alle grün')).toBeTruthy();
    expect(within(within(glance).getByRole('region', { name: 'Apps ↗' })).getByText('1 Störung')).toBeTruthy();
    expect(within(within(glance).getByRole('region', { name: 'Agents' })).getByText('4 arbeiten')).toBeTruthy();
    const alerts = within(glance).getByRole('region', { name: 'Alarme ↗' });
    expect(within(alerts).getByText('3 offen')).toBeTruthy();
    // The worst alert is the one named, and the tile opens it in the chat.
    expect(within(alerts).getByText('Shop: Checkout p95 900 ms')).toBeTruthy();
    expect(within(alerts).getByRole('link').getAttribute('href')).toBe('#/chat/shop?m=m-checkout');
    // Costs show once the session says the role may see them: wait for it.
    expect(within(await within(glance).findByRole('region', { name: 'Kosten ↗' })).getByText(/1\.084/)).toBeTruthy();
  });

  test('a developer sees no costs and nothing of the platform', async () => {
    renderConsole('#/chat', 'jonas');
    await signedIn('Jonas Falk');
    const glance = await screen.findByRole('region', { name: 'Auf einen Blick' });
    expect(within(within(glance).getByRole('region', { name: 'Agents' })).getByText('3 arbeiten')).toBeTruthy();
    expect(within(within(glance).getByRole('region', { name: 'Alarme ↗' })).getByText('2 offen')).toBeTruthy();
    expect(within(glance).queryByRole('region', { name: /Kosten/ })).toBeNull();
  });

  test('an alert sent to an issue leaves the count', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    const row = (await screen.findByText('Checkout p95 900 ms', { selector: 'li *' })).closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: /Issue/ }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Alarme ↗' })).getByText('2 offen')).toBeTruthy());
  });
});

describe('Switched-on entries', () => {
  test('an extension and a module show their empty state and where they come from', async () => {
    const ext = renderConsole('#/bestellungen');
    expect(await screen.findByRole('heading', { name: 'Bestellungen', level: 1 })).toBeTruthy();
    expect(screen.getByText('Erweiterung der App shop')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Bestellungen/ }).getAttribute('aria-current')).toBe('page');
    ext.unmount();
    renderConsole('#/verwaltung/ki-modelle');
    expect(await screen.findByRole('heading', { name: 'KI-Modelle', level: 1 })).toBeTruthy();
    expect(screen.getByText('Modul')).toBeTruthy();
  });

  test('Kosten shows the month, the forecast and the budget', async () => {
    renderConsole('#/verwaltung/kosten');
    const meter = await screen.findByRole('meter', { name: 'Budget verbraucht' });
    expect(meter.getAttribute('aria-valuetext')).toBe('43 % des Budgets, Prognose 64 %');
  });
});

describe('Keyboard', () => {
  test('the first Tab reaches the skip link, which moves focus to the screen', async () => {
    const user = userEvent.setup();
    renderConsole('#/projekte');
    await screen.findByRole('heading', { name: 'Projekte', level: 1 });
    await user.tab();
    const skip = screen.getByRole('button', { name: 'Zum Inhalt springen' });
    expect(document.activeElement).toBe(skip);
    await user.keyboard('{Enter}');
    expect(document.activeElement?.tagName).toBe('MAIN');
  });

  test('⌘K and Ctrl+K focus the question; Escape clears it and leaves', async () => {
    const user = userEvent.setup();
    renderConsole('#/projekte');
    const ask = (await screen.findByRole('textbox', { name: 'Suchen oder Agent fragen' })) as HTMLInputElement;
    await user.keyboard('{Meta>}k{/Meta}');
    expect(document.activeElement).toBe(ask);
    await user.keyboard('Shop?');
    await user.keyboard('{Escape}');
    expect(ask.value).toBe('');
    expect(document.activeElement).not.toBe(ask);
    await user.keyboard('{Control>}k{/Control}');
    expect(document.activeElement).toBe(ask);
  });

  test('Verwaltung opens with Enter, arrows move, Enter follows the entry', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    const gear = await screen.findByRole('button', { name: 'Verwaltung' });
    gear.focus();
    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement?.textContent).toMatch(/^Secrets/);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.hash).toBe('#/verwaltung/secrets'));
    expect(await screen.findByRole('heading', { name: 'Secrets', level: 1 })).toBeTruthy();
  });

  test('the theme is chosen in the account menu by keyboard and remembered', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    (await screen.findByRole('button', { name: 'Konto: Mara Lindqvist' })).focus();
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
  for (const [hash, as] of [
    ['#/chat', 'mara'],
    ['#/chat', 'jonas'],
    ['#/verwaltung/team', 'mara'],
    ['#/verwaltung/kosten', 'mara'],
    ['#/verwaltung/kosten', 'lea'],
    ['#/bestellungen', 'mara'],
    ['#/projekte', 'lea'],
    ['#/projekte/plattform', 'jonas'],
  ] as const) {
    test(`no axe violations on ${hash} as ${as}`, async () => {
      renderConsole(hash, as);
      await screen.findByRole('heading', { level: 1 });
      await waitFor(() => expect(screen.queryByText('Lädt …')).toBeNull());
      expect(await a11yViolations()).toEqual([]);
    }, 20_000);
  }
});
