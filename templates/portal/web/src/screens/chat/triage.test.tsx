import { describe, expect, test } from 'bun:test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { ariaSnapshot } from '../../../test/aria';
import { a11yViolations, renderConsole } from '../../../test/render';

const mineList = async () => within(await screen.findByRole('list', { name: /^Bei mir/ }));
const titles = async () => (await mineList()).getAllByRole('listitem').map((row) => row.querySelector('strong')?.textContent);
const focusedTitle = () => document.activeElement?.closest('[data-row]')?.querySelector('strong, .truncate')?.textContent;

/** Records the requests that cross the responder; `ask` reads the responder directly, as another tab would. */
function recorder() {
  const requests: { method: string; url: string; key: string | null; body: unknown }[] = [];
  let ask: FetchLike = () => Promise.reject(new Error('not rendered'));
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) => {
      ask = fetch;
      const method = init.method ?? 'GET';
      if (method !== 'GET') {
        requests.push({ method, url, key: new Headers(init.headers).get('Idempotency-Key'), body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      }
      return fetch(url, init);
    };
  return { wrap, requests, ask: (url: string, init: RequestInit = {}) => ask(url, init) };
}

describe('Offen from the keyboard', () => {
  test('j and k move through the rows, e and i settle the focused one and the focus moves on', async () => {
    const user = userEvent.setup();
    renderConsole('/chat/offen');
    expect(await titles()).toEqual([
      'Checkout langsam',
      'Netto oder brutto?',
      'Budget pro Konto bei Rahmenverträgen?',
      'Zugang des Mail-Versands erneuern',
      'Ausnahme für den Lieferanten-Zugang prüfen',
    ]);
    await user.keyboard('j');
    expect(focusedTitle()).toBe('Checkout langsam');
    await user.keyboard('jjk');
    expect(focusedTitle()).toBe('Netto oder brutto?');
    await user.keyboard('k');
    expect(focusedTitle()).toBe('Checkout langsam');

    await user.keyboard('e');
    await waitFor(() => expect(screen.queryByText('Checkout langsam', { selector: 'strong' })).toBeNull());
    expect(screen.getByText('Erledigt: Checkout langsam')).toBeTruthy();
    await waitFor(() => expect(focusedTitle()).toBe('Netto oder brutto?'));

    await user.keyboard('ji');
    await waitFor(() => expect(screen.queryByText('Budget pro Konto bei Rahmenverträgen?', { selector: 'strong' })).toBeNull());
    await waitFor(() => expect(focusedTitle()).toBe('Zugang des Mail-Versands erneuern'));
    // A task offers no Ignorieren: i does nothing there.
    await user.keyboard('i');
    expect(await titles()).toEqual(['Netto oder brutto?', 'Zugang des Mail-Versands erneuern', 'Ausnahme für den Lieferanten-Zugang prüfen']);
  });

  test('1 … 9 pick a quick answer of the focused item; a number it does not have does nothing', async () => {
    const user = userEvent.setup();
    const { wrap, requests } = recorder();
    renderConsole('/chat/offen', { wrap });
    await mineList();
    await user.keyboard('jj');
    expect(focusedTitle()).toBe('Netto oder brutto?');
    await user.keyboard('3');
    expect(requests).toEqual([]);
    await user.keyboard('2');
    await waitFor(() => expect(screen.queryByText('Netto oder brutto?', { selector: 'strong' })).toBeNull());
    expect(screen.getByText('Entschieden (Brutto): Netto oder brutto?')).toBeTruthy();
    expect(requests[0]?.body).toEqual({ action: 'choose', choice: 'brutto' });
  });

  test('z takes the last action back: the item returns in its place, with the focus', async () => {
    const user = userEvent.setup();
    renderConsole('/chat/offen');
    await mineList();
    await user.keyboard('jje');
    await waitFor(() => expect(screen.queryByText('Netto oder brutto?', { selector: 'strong' })).toBeNull());
    await user.keyboard('e');
    await waitFor(() => expect(screen.queryByText('Budget pro Konto bei Rahmenverträgen?', { selector: 'strong' })).toBeNull());
    await user.keyboard('z');
    await waitFor(() => expect(focusedTitle()).toBe('Budget pro Konto bei Rahmenverträgen?'));
    await user.keyboard('z');
    await waitFor(() => expect(focusedTitle()).toBe('Netto oder brutto?'));
    expect(await titles()).toEqual([
      'Checkout langsam',
      'Netto oder brutto?',
      'Budget pro Konto bei Rahmenverträgen?',
      'Zugang des Mail-Versands erneuern',
      'Ausnahme für den Lieferanten-Zugang prüfen',
    ]);
    expect(screen.getByText('Rückgängig: Netto oder brutto?')).toBeTruthy();
    // Nothing left to take back.
    expect(screen.queryByRole('button', { name: 'Rückgängig' })).toBeNull();
  });

  test('Enter on a row opens the item’s message; r opens it with the answer in its thread started', async () => {
    const user = userEvent.setup();
    renderConsole('/chat/offen');
    await mineList();
    await user.keyboard('j{Enter}');
    await waitFor(() => expect(window.location.pathname).toBe('/chat/shop/m-shop-3'));
    await user.keyboard('go');
    await mineList();
    await user.keyboard('jjjr');
    await waitFor(() => expect(window.location.pathname).toBe('/chat/mara-b2b/m-mara-b2b-7'));
    const field = await screen.findByRole('textbox', { name: 'Antwort an Jonas Falk im Thread' });
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  test('single keys do nothing in a text field, and nothing when switched off', async () => {
    const user = userEvent.setup();
    const { wrap, requests } = recorder();
    renderConsole('/chat/offen', { wrap });
    await mineList();
    await user.keyboard('j');
    const find = screen.getByRole('textbox', { name: 'Kanal suchen' });
    await user.click(find);
    await user.keyboard('jkeiz1r');
    expect((find as HTMLInputElement).value).toBe('jkeiz1r');
    expect(requests).toEqual([]);
    expect((await titles()).length).toBe(5);

    await user.clear(find);
    await user.click(screen.getByRole('button', { name: /^Konto/ }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Einzeltasten-Kürzel' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await user.keyboard('je');
    expect(focusedTitle()).toBeUndefined();
    expect(requests).toEqual([]);
    expect((await titles()).length).toBe(5);
  });

  test('every item says why it is open, and what ✓ does where it offers ✓', async () => {
    renderConsole('/chat/offen');
    const rows = (await mineList()).getAllByRole('listitem');
    const task = 'Erledigt, die Aufgabe kehrt zurück, falls die Prüfung rot bleibt';
    const lines = [
      /^feuert seit .+ · prod · ✓ Ausblenden, bis der Alarm wieder feuert$/,
      /^dev-agent hat dich erwähnt · .+ · ✓ Beantwortet$/,
      /^Jonas Falk hat dich erwähnt · .+ · ✓ Beantwortet$/,
      new RegExp(`^überfällig seit .+ · ✓ ${task}$`),
      new RegExp(`^fällig .+ · ✓ ${task}$`),
    ];
    expect(rows).toHaveLength(lines.length);
    rows.forEach((row, i) => expect(row.querySelector('.text-xs')?.textContent ?? '').toMatch(lines[i] ?? /^$/));
    const others = within(screen.getByRole('list', { name: /^Bei anderen/ }));
    expect(others.getByText(/feuert seit/)).toBeTruthy();
  });
});

describe('Rückgängig through the fixture responder', () => {
  test('✓, then Rückgängig: the action is taken by its key and taken back by its id, and the responder has the item again', async () => {
    const user = userEvent.setup();
    const { wrap, requests, ask } = recorder();
    renderConsole('/chat/offen', { wrap });
    const row = (await mineList()).getByText('Checkout langsam').closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: /^✓/ }));
    await waitFor(() => expect(screen.queryByText('Checkout langsam', { selector: 'strong' })).toBeNull());
    const offenOf = async () => (await (await ask('/api/v1/offen')).json()) as { items: { id: string }[] };
    expect((await offenOf()).items.map((i) => i.id)).not.toContain('alert-00000000000da001');

    await user.click(screen.getByRole('button', { name: 'Rückgängig' }));
    await waitFor(() => expect((screen.getByText('Checkout langsam', { selector: 'strong' }))).toBeTruthy());
    await waitFor(() => expect(requests).toHaveLength(2));
    const [take, back] = requests;
    expect(take?.method).toBe('POST');
    expect(take?.url).toBe('/api/v1/offen/alert-00000000000da001/actions');
    expect(back?.method).toBe('DELETE');
    expect(back?.url).toBe(`/api/v1/offen/alert-00000000000da001/actions/${take?.key ?? ''}`);
    expect((await offenOf()).items[0]?.id).toBe('alert-00000000000da001');
    // The item stays after the reload that follows the write.
    await waitFor(() => expect(screen.getByRole('link', { name: /^Offen/ }).textContent).toBe('Offen5'));
  });

  test('a Rückgängig the component refuses takes the item out again and says so', async () => {
    const user = userEvent.setup();
    const refuse =
      (fetch: FetchLike): FetchLike =>
      async (url, init) =>
        init.method === 'DELETE' ? new Response(JSON.stringify({ error: { code: 'not-found', message: 'gone', requestId: 'r' } }), { status: 404 }) : fetch(url, init);
    renderConsole('/chat/offen', { wrap: refuse });
    await mineList();
    await user.keyboard('je');
    await waitFor(() => expect(screen.queryByText('Checkout langsam', { selector: 'strong' })).toBeNull());
    await user.keyboard('z');
    expect(await screen.findByText(/^Nicht rückgängig gemacht: Checkout langsam/)).toBeTruthy();
    expect(screen.queryByText('Checkout langsam', { selector: 'strong' })).toBeNull();
  });
});

describe('Offen, its look to assistive technology', () => {
  test('its ARIA snapshot', async () => {
    renderConsole('/chat/offen');
    await mineList();
    const offen = screen.getByRole('region', { name: 'Offen' });
    expect(ariaSnapshot(offen)).toBe(
      [
        '- region "Offen"',
        '  - heading "Offen" [level=1]',
        '  - status',
        '  - heading "Bei mir5" [level=2]',
        '  - list "Bei mir5"',
        '    - listitem',
        '      - button "✓ Ausblenden, bis der Alarm wieder feuert"',
        '      - button "Ignorieren"',
        '      - link "# shop ↗"',
        '    - listitem',
        '      - button "Netto"',
        '      - button "Brutto"',
        '      - button "✓ Beantwortet"',
        '      - button "Ignorieren"',
        '      - link "# mara-b2b ↗"',
        '    - listitem',
        '      - button "✓ Beantwortet"',
        '      - button "Ignorieren"',
        '      - link "# mara-b2b ↗"',
        '    - listitem',
        '      - button "✓ Erledigt, die Aufgabe kehrt zurück, falls die Prüfung rot bleibt"',
        '      - link "Mail-Anbieter ↗"',
        '    - listitem',
        '      - button "✓ Erledigt, die Aufgabe kehrt zurück, falls die Prüfung rot bleibt"',
        '  - heading "Bei anderen · 1" [level=2]',
        '  - list "Bei anderen · 1"',
        '    - listitem',
        '      - link "Öffnen: Freigabe-Mails verzögert"',
      ].join('\n'),
    );
  });

  test('has no axe violations with a focused row and Rückgängig on offer', async () => {
    const user = userEvent.setup();
    renderConsole('/chat/offen');
    await mineList();
    await user.keyboard('je');
    await screen.findByRole('button', { name: 'Rückgängig' });
    await user.keyboard('j');
    expect(await a11yViolations()).toEqual([]);
  });
});
