import { describe, expect, test } from 'bun:test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { a11yViolations, renderConsole, scenario } from '../../../test/render';

const mineList = async () => within(await screen.findByRole('list', { name: /^Bei mir/ }));
const rowOf = (list: ReturnType<typeof within>, title: string) => list.getByText(title).closest('li') as HTMLElement;

describe('Offen', () => {
  test('is the default view: Bei mir and Bei anderen across all projects, each with why it is open', async () => {
    renderConsole('#/chat');
    const mine = await mineList();
    expect(mine.getAllByRole('listitem')).toHaveLength(5);
    expect(within(rowOf(mine, 'Checkout langsam')).getByText('Alarm')).toBeTruthy();
    expect(within(rowOf(mine, 'Zugang des Mail-Versands erneuern')).getByText('Überfällig')).toBeTruthy();
    expect(within(rowOf(mine, 'Budget pro Konto bei Rahmenverträgen?')).getByText(/^Jonas Falk hat dich erwähnt/)).toBeTruthy();
    const others = within(screen.getByRole('list', { name: /^Bei anderen/ }));
    expect(others.getAllByRole('listitem')).toHaveLength(1);
    // Who has the ball, human or agent, is visible.
    expect(screen.getByTitle('Agent ops-agent hat den Ball')).toBeTruthy();
  });

  test('the sidebar shows Offen first with its count, then the platform, the apps and the general channels', async () => {
    renderConsole('#/chat');
    const nav = await screen.findByRole('navigation', { name: 'Kanäle' });
    const links = within(nav).getAllByRole('link');
    expect(links[0]?.textContent).toBe('Offen5');
    expect(links[0]?.getAttribute('aria-current')).toBe('page');
    expect(within(nav).getAllByRole('heading').map((h) => h.textContent)).toEqual(['Plattform', 'Apps', 'Kanäle']);
    expect(within(within(nav).getByRole('list', { name: 'Plattform' })).getByText('plattform')).toBeTruthy();
    // Channels waiting on me carry a marker; general channels never do.
    expect(within(within(nav).getByRole('link', { name: /mara-b2b/ })).getByRole('img', { name: 'wartet auf dich' })).toBeTruthy();
    expect(within(within(nav).getByRole('link', { name: /allgemein/ })).queryByRole('img', { name: 'wartet auf dich' })).toBeNull();
  });

  test('✓ makes an item disappear and says what was done', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    const row = rowOf(await mineList(), 'Checkout langsam');
    await user.click(within(row).getByRole('button', { name: '✓ Ausblenden, bis der Alarm wieder feuert' }));
    await waitFor(() => expect(screen.queryByText('Checkout langsam', { selector: 'strong' })).toBeNull());
    expect((await mineList()).getAllByRole('listitem')).toHaveLength(4);
    expect(within(screen.getByRole('status')).getByText('Erledigt: Checkout langsam')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('link', { name: /^Offen/ }).textContent).toBe('Offen4'));
  });

  test('a quick answer and Ignorieren settle items too', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    await user.click(within(rowOf(await mineList(), 'Netto oder brutto?')).getByRole('button', { name: 'Netto' }));
    await waitFor(() => expect(screen.queryByText('Netto oder brutto?')).toBeNull());
    expect(screen.getByText('Entschieden (Netto): Netto oder brutto?')).toBeTruthy();
    await user.click(within(rowOf(await mineList(), 'Budget pro Konto bei Rahmenverträgen?')).getByRole('button', { name: 'Ignorieren' }));
    await waitFor(() => expect(screen.queryByText('Budget pro Konto bei Rahmenverträgen?')).toBeNull());
  });

  test('a refused action brings the item back and says why', async () => {
    const user = userEvent.setup();
    const refuse =
      (fetch: FetchLike): FetchLike =>
      async (url, init) =>
        init.method === 'POST' && url.startsWith('/api/v1/offen/')
          ? new Response(JSON.stringify({ error: { code: 'conflict', message: 'changed', requestId: 'r' } }), { status: 409 })
          : fetch(url, init);
    renderConsole('#/chat', { wrap: refuse });
    await user.click(within(rowOf(await mineList(), 'Checkout langsam')).getByRole('button', { name: /^✓/ }));
    expect(await screen.findByText(/^Nicht gespeichert: Checkout langsam/)).toBeTruthy();
    expect((await mineList()).getByText('Checkout langsam')).toBeTruthy();
  });

  test('one finding across projects is one item with the projects as chips', async () => {
    const offen = structuredClone(scenario('demo')['offen']) as { items: { id: string; projects: string[] }[] };
    for (const item of offen.items) if (item.id === 'i-task-fx-dt-1') item.projects = ['mara-b2b', 'shop', 'lager'];
    renderConsole('#/chat', { overrides: { offen } });
    const chips = within(within(rowOf(await mineList(), 'Zugang des Mail-Versands erneuern')).getByLabelText('Betroffene Projekte'));
    expect(chips.getAllByText(/./).map((c) => c.textContent)).toEqual(['Mara B2B', 'Shop', 'Lager']);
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
    expect(strip.textContent).toContain('3 offen hier');
    await user.click(strip);
    const here = within(screen.getByRole('list', { name: 'Offen hier: bei mir' }));
    expect(here.getAllByRole('listitem')).toHaveLength(3);
    expect(here.queryByText('Checkout langsam')).toBeNull();
    expect(within(screen.getByRole('list', { name: 'Offen hier: bei anderen' })).getByText('Freigabe-Mails verzögert')).toBeTruthy();
  });

  test('shows text with mentions, deploys as lines and alerts as cards that link to Monitoring', async () => {
    renderConsole('#/chat/mara-b2b');
    expect(await screen.findByRole('heading', { name: '# mara-b2b', level: 1 })).toBeTruthy();
    const messages = within(screen.getByRole('list', { name: 'Nachrichten' }));
    expect(await messages.findByText('Wo ist das Limit für Freigaben definiert?')).toBeTruthy();
    expect(messages.getByText('@Mara')).toBeTruthy();
    expect(messages.getByText('Versandlabel als PDF')).toBeTruthy();
    expect(messages.getByText('1 Antwort')).toBeTruthy();
    const alert = messages.getByText('Freigabe-Mails verzögert').closest('li') as HTMLElement;
    expect(within(alert).getByRole('link', { name: 'Monitoring ↗' }).getAttribute('href')).toBe('#/projekte/mara-b2b/monitoring');
  });

  test('a sent message appears in the channel', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat/lager');
    await user.type(await screen.findByRole('textbox', { name: 'Nachricht an #lager' }), 'Ja, auch für die Außenlager.{Enter}');
    expect(await screen.findByText('Ja, auch für die Außenlager.')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Nachricht an #lager' }) as HTMLInputElement).value).toBe('');
  });

  test('a message that reached the component without an answer is not stored twice when sent again', async () => {
    const user = userEvent.setup();
    const keys: string[] = [];
    let lose = true;
    const lossy =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        if (init.method !== 'POST' || !url.endsWith('/messages')) return fetch(url, init);
        keys.push(new Headers(init.headers).get('Idempotency-Key') ?? '');
        const response = await fetch(url, init);
        // Stored, but the answer is lost: on each of the client's own retries too.
        if (lose) throw new TypeError('network down');
        return response;
      };
    renderConsole('#/chat/lager', { wrap: lossy });
    const box = await screen.findByRole('textbox', { name: 'Nachricht an #lager' });
    await user.type(box, 'Einmal, bitte.{Enter}');
    expect(await screen.findByText(/^Nicht gesendet/, {}, { timeout: 10_000 })).toBeTruthy();
    const tries = keys.length;
    lose = false;
    await user.click(screen.getByRole('button', { name: 'Senden' }));
    await waitFor(() => expect(keys.length).toBe(tries + 1));
    expect(new Set(keys).size).toBe(1);
    await waitFor(() => expect(screen.getAllByText('Einmal, bitte.')).toHaveLength(1));
  }, 20_000);

  test('an unknown channel says so', async () => {
    renderConsole('#/chat/nirgends');
    expect(await screen.findByRole('heading', { name: 'Kanal nicht gefunden', level: 1 })).toBeTruthy();
  });

  test('has no axe violations', async () => {
    renderConsole('#/chat/mara-b2b');
    await screen.findByText('Wo ist das Limit für Freigaben definiert?');
    expect(await a11yViolations()).toEqual([]);
  });
});
