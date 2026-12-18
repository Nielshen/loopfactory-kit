import { describe, expect, test } from 'bun:test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { a11yViolations, renderConsole } from '../../../test/render';

const mineList = async () => within(await screen.findByRole('list', { name: /^Bei mir/ }));

describe('Offen', () => {
  test('is the default view: Bei mir and Bei anderen across all projects', async () => {
    renderConsole('#/chat');
    const mine = await mineList();
    expect(mine.getAllByRole('listitem')).toHaveLength(7);
    expect(mine.getByText('Kubernetes 1.36.8 → 1.37.0')).toBeTruthy();
    expect(mine.getByText('Checkout p95 900 ms')).toBeTruthy();
    const others = within(screen.getByRole('list', { name: /^Bei anderen/ }));
    expect(others.getAllByRole('listitem')).toHaveLength(8);
    // Who has the ball, human or agent, is visible.
    expect(screen.getAllByTitle('Agent dev-agent hat den Ball').length).toBeGreaterThan(0);
    expect(screen.getByTitle('Mensch Jonas Falk hat den Ball')).toBeTruthy();
    expect(screen.getByTitle('Bot Renovate hat den Ball')).toBeTruthy();
  });

  test('the sidebar shows Offen first with its count, then project channels, general channels and direct chats', async () => {
    renderConsole('#/chat');
    const nav = await screen.findByRole('navigation', { name: 'Kanäle' });
    const links = within(nav).getAllByRole('link');
    expect(links[0]?.textContent).toBe('Offen7');
    expect(links[0]?.getAttribute('aria-current')).toBe('page');
    const sections = within(nav)
      .getAllByRole('heading')
      .map((h) => h.textContent);
    expect(sections).toEqual(['Plattform', 'Apps', 'Kanäle', 'Direkt']);
    expect(within(within(nav).getByRole('list', { name: 'Plattform' })).getByText('plattform')).toBeTruthy();
    // Channels waiting on me carry a marker; general channels never do.
    const mara = within(nav).getByRole('link', { name: /mara-b2b/ });
    expect(within(mara).getByRole('img', { name: 'wartet auf dich' })).toBeTruthy();
    expect(within(within(nav).getByRole('link', { name: /allgemein/ })).queryByRole('img', { name: 'wartet auf dich' })).toBeNull();
  });

  test('✓ makes an item disappear, Rückgängig brings it back', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    const mine = await mineList();
    const row = mine.getByText('Kubernetes 1.36.8 → 1.37.0').closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: '✓ Do 06:00 freigeben' }));
    await waitFor(() => expect(screen.queryByText('Kubernetes 1.36.8 → 1.37.0')).toBeNull());
    expect((await mineList()).getAllByRole('listitem')).toHaveLength(6);
    expect(screen.getByRole('link', { name: /^Offen/ }).textContent).toBe('Offen6');

    await user.click(within(screen.getByRole('status')).getByRole('button', { name: 'Rückgängig' }));
    expect(await screen.findByText('Kubernetes 1.36.8 → 1.37.0')).toBeTruthy();
  });

  test('a quick answer, → Issue and Ignorieren settle items too', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    const mine = await mineList();
    const adr = mine.getByText('ADR-0019 · Freigabe großer Bestellungen').closest('li') as HTMLElement;
    await user.click(within(adr).getByRole('button', { name: 'B' }));
    await waitFor(() => expect(screen.queryByText('ADR-0019 · Freigabe großer Bestellungen')).toBeNull());
    const alert = (await mineList()).getByText('Checkout p95 900 ms').closest('li') as HTMLElement;
    await user.click(within(alert).getByRole('button', { name: '→ Issue' }));
    await waitFor(() => expect(screen.queryByText('Checkout p95 900 ms')).toBeNull());
  });

  test('one finding across projects is one item with the projects as chips', async () => {
    renderConsole('#/chat');
    const row = (await mineList()).getByText(/CVE-2026-31337/).closest('li') as HTMLElement;
    const chips = within(within(row).getByLabelText('Betroffene Projekte'));
    expect(chips.getByText('Mara B2B')).toBeTruthy();
    expect(chips.getByText('Shop')).toBeTruthy();
    expect(chips.getByText('Lager')).toBeTruthy();
  });

  test('has no axe violations', async () => {
    renderConsole('#/chat');
    await mineList();
    expect(await a11yViolations()).toEqual([]);
  });
});

describe('Channel', () => {
  test('the strip shows only what is open for this channel’s project', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat/mara-b2b');
    const strip = await screen.findByRole('button', { name: /offen hier/ });
    // CVE (three projects incl. Mara B2B), ADR, Netto, Review, mention; not Kubernetes or the Shop alarm.
    expect(strip.textContent).toContain('5 offen hier');
    await user.click(strip);
    const here = within(screen.getByRole('list', { name: 'Offen hier: bei mir' }));
    expect(here.getAllByRole('listitem')).toHaveLength(5);
    expect(here.queryByText('Kubernetes 1.36.8 → 1.37.0')).toBeNull();
    expect(here.queryByText('Checkout p95 900 ms')).toBeNull();
    const others = within(screen.getByRole('list', { name: 'Offen hier: bei anderen' }));
    expect(others.getByText('Preislisten-Import')).toBeTruthy();
    expect(others.queryByText('worker-2 · Speicher 86 %')).toBeNull();
  });

  test('the platform channel’s strip holds the platform items', async () => {
    renderConsole('#/chat/plattform');
    expect((await screen.findByRole('button', { name: /offen hier/ })).textContent).toContain('1 offen hier');
  });

  test('shows doc and PR comments with quote and link, the ADR card, the transcript card and the review card', async () => {
    renderConsole('#/chat/mara-b2b');
    expect(await screen.findByRole('heading', { name: '# mara-b2b', level: 1 })).toBeTruthy();
    expect(await screen.findByText('innerhalb von 24 Stunden', { selector: 'mark' })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'bestellfreigabe.md ↗' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'PR #139 ↗' })).toBeTruthy();
    const adr = screen.getByRole('article', { name: 'ADR-0019' });
    for (const name of ['Annehmen', 'Ablehnen', 'Kommentieren']) expect(within(adr).getByRole('button', { name })).toBeTruthy();
    expect(within(screen.getByRole('article', { name: 'Anruf-Transkript' })).getByRole('button', { name: '→ ADR-Entwurf' })).toBeTruthy();
    expect(screen.getByRole('article', { name: /Review von review-agent/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /config\/freigabe\.ts:14/ })).toBeTruthy();
  });

  test('Annehmen decides the ADR and settles its item', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat/mara-b2b');
    const adr = await screen.findByRole('article', { name: 'ADR-0019' });
    await user.click(within(adr).getByRole('button', { name: 'Annehmen' }));
    expect((await within(adr).findByRole('status')).textContent).toContain('Angenommen · B · Budget pro Konto');
    expect((await screen.findByRole('button', { name: /offen hier/ })).textContent).toContain('4 offen hier');
  });

  test('a thread opens in place as a shared session, and the review’s remarks are its replies', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat/mara-b2b');
    await screen.findByRole('article', { name: /Review von review-agent/ });
    await user.click(screen.getByRole('button', { name: '8 Antworten ▾' }));
    const thread = screen.getByRole('group', { name: 'Thread' });
    expect(within(thread).getByText('Gemeinsame Session · läuft auf der Plattform')).toBeTruthy();
    const open = within(thread).getByRole('group', { name: 'Anmerkung 3 von 4' });
    await user.click(within(open).getByRole('button', { name: 'Übernehmen' }));
    expect(await within(thread).findByText('übernommen')).toBeTruthy();
  });

  test('alert and security cards are compact, unfold, and turn into an issue', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat/mara-b2b');
    const alert = await screen.findByRole('article', { name: 'Alarm' });
    const toggle = within(alert).getByRole('button', { name: /Freigabe-Mails verzögert/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(toggle);
    await user.click(within(alert).getByRole('button', { name: '→ Issue' }));
    expect(await within(alert).findByText('Issue angelegt')).toBeTruthy();
    const security = screen.getByRole('article', { name: 'Sicherheitsbefund' });
    expect(within(security).getByText('Entscheidung offen')).toBeTruthy();
    await user.click(within(security).getByRole('button', { name: /Basis-Image/ }));
    expect(within(security).getByRole('button', { name: '→ Issue' })).toBeTruthy();
  });

  test('the ✨ draft is private until sent; sent unedited it is mine, marked with KI-Hilfe', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat/mara-b2b');
    await user.click(await screen.findByRole('button', { name: 'Entwurf mit KI, nur für dich' }));
    const panel = await screen.findByRole('region', { name: 'Entwurf, nur für dich' });
    expect(within(panel).getByText('Nur für dich')).toBeTruthy();
    expect(within(panel).getByText('unverändert')).toBeTruthy();
    expect(within(within(panel).getByLabelText('Quellen')).getByRole('link', { name: /Rahmenvertrag §4/ })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: /Agent antworten lassen/ })).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: 'Als meine Nachricht senden' }));
    expect(await screen.findByText(/Ja, auch bei Rahmenverträgen/)).toBeTruthy();
    expect(screen.getByText('✨ mit KI-Hilfe')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Entwurf, nur für dich' })).toBeNull();
  });

  test('✨ Entwurf in Offen opens the channel with the draft', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    const row = (await mineList()).getByText('Budget pro Konto bei Rahmenverträgen?').closest('li') as HTMLElement;
    await user.click(within(row).getByRole('link', { name: '✨ Entwurf' }));
    expect(await screen.findByRole('region', { name: 'Entwurf, nur für dich' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '# mara-b2b', level: 1 })).toBeTruthy();
  });

  test('has no axe violations, with threads and the draft open', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat/mara-b2b?entwurf=1');
    await screen.findByRole('region', { name: 'Entwurf, nur für dich' });
    await user.click(screen.getByRole('button', { name: '8 Antworten ▾' }));
    await user.click(screen.getByRole('button', { name: /offen hier/ }));
    expect(await a11yViolations()).toEqual([]);
  });
});
