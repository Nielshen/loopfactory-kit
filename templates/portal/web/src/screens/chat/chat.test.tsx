import { describe, expect, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { a11yViolations, fakeClock, renderConsole, scenario } from '../../../test/render';

const mineList = async () => within(await screen.findByRole('list', { name: /^Bei mir/ }));
const rowOf = (list: ReturnType<typeof within>, title: string) => list.getByText(title).closest('li') as HTMLElement;

describe('Offen', () => {
  test('is the default view: Bei mir and Bei anderen across all projects, each with why it is open', async () => {
    renderConsole('/chat');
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
    renderConsole('/chat');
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
    renderConsole('/chat');
    const row = rowOf(await mineList(), 'Checkout langsam');
    await user.click(within(row).getByRole('button', { name: '✓ Ausblenden, bis der Alarm wieder feuert' }));
    await waitFor(() => expect(screen.queryByText('Checkout langsam', { selector: 'strong' }) === null).toBe(true));
    expect((await mineList()).getAllByRole('listitem')).toHaveLength(4);
    expect(within(within(screen.getByRole('region', { name: 'Offen' })).getByRole('status')).getByText('Erledigt: Checkout langsam')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('link', { name: /^Offen/ }).textContent).toBe('Offen4'));
  });

  test('a quick answer and Ignorieren settle items too', async () => {
    const user = userEvent.setup();
    renderConsole('/chat');
    await user.click(within(rowOf(await mineList(), 'Netto oder brutto?')).getByRole('button', { name: 'Netto' }));
    await waitFor(() => expect(screen.queryByText('Netto oder brutto?') === null).toBe(true));
    expect(screen.getByText('Entschieden (Netto): Netto oder brutto?')).toBeTruthy();
    await user.click(within(rowOf(await mineList(), 'Budget pro Konto bei Rahmenverträgen?')).getByRole('button', { name: 'Ignorieren' }));
    await waitFor(() => expect(screen.queryByText('Budget pro Konto bei Rahmenverträgen?') === null).toBe(true));
  });

  test('a refused action brings the item back and says why', async () => {
    const user = userEvent.setup();
    const refuse =
      (fetch: FetchLike): FetchLike =>
      async (url, init) =>
        init.method === 'POST' && url.startsWith('/api/v1/offen/')
          ? new Response(JSON.stringify({ error: { code: 'conflict', message: 'changed', requestId: 'r' } }), { status: 409 })
          : fetch(url, init);
    renderConsole('/chat', { wrap: refuse });
    await user.click(within(rowOf(await mineList(), 'Checkout langsam')).getByRole('button', { name: /^✓/ }));
    expect(await screen.findByText(/^Nicht gespeichert: Checkout langsam/)).toBeTruthy();
    expect((await mineList()).getByText('Checkout langsam')).toBeTruthy();
  });

  test('one finding across projects is one item with the projects as chips', async () => {
    const offen = structuredClone(scenario('demo')['offen']) as { items: { id: string; projects: string[] }[] };
    for (const item of offen.items) if (item.id === 'task-00000000000d7001') item.projects = ['mara-b2b', 'shop', 'lager'];
    renderConsole('/chat', { overrides: { offen } });
    const chips = within(within(rowOf(await mineList(), 'Zugang des Mail-Versands erneuern')).getByLabelText('Betroffene Projekte'));
    expect(chips.getAllByText(/./).map((c) => c.textContent)).toEqual(['Mara B2B', 'Shop', 'Lager']);
  });

  test('has no axe violations', async () => {
    renderConsole('/chat');
    await mineList();
    expect(await a11yViolations()).toEqual([]);
  });
});

describe('Channel', () => {
  test('the strip shows only what is open for this channel’s project', async () => {
    const user = userEvent.setup();
    renderConsole('/chat/mara-b2b');
    const strip = await screen.findByRole('button', { name: /offen hier/ });
    expect(strip.textContent).toContain('3 offen hier');
    await user.click(strip);
    const here = within(screen.getByRole('list', { name: 'Offen hier: bei mir' }));
    expect(here.getAllByRole('listitem')).toHaveLength(3);
    expect(here.queryByText('Checkout langsam')).toBeNull();
    expect(within(screen.getByRole('list', { name: 'Offen hier: bei anderen' })).getByText('Freigabe-Mails verzögert')).toBeTruthy();
  });

  test('shows text with mentions, deploys as lines and alerts as cards that link to Monitoring', async () => {
    renderConsole('/chat/mara-b2b');
    expect(await screen.findByRole('heading', { name: '# mara-b2b', level: 1 })).toBeTruthy();
    const messages = within(screen.getByRole('list', { name: 'Nachrichten' }));
    expect(await messages.findByText('Wo ist das Limit für Freigaben definiert?')).toBeTruthy();
    expect(messages.getByText('@Mara')).toBeTruthy();
    expect(messages.getByText('Versandlabel als PDF')).toBeTruthy();
    expect(messages.getByText('1 Antwort')).toBeTruthy();
    const alert = messages.getByText('Freigabe-Mails verzögert').closest('li') as HTMLElement;
    expect(within(alert).getByRole('link', { name: 'Monitoring ↗' }).getAttribute('href')).toBe('/projekte/mara-b2b/monitoring?env=prod#alert-fx-da-2');
  });

  test('a sent message appears in the channel', async () => {
    const user = userEvent.setup();
    renderConsole('/chat/lager');
    await user.type(await screen.findByRole('textbox', { name: 'Nachricht an #lager' }), 'Ja, auch für die Außenlager.{Enter}');
    expect(await screen.findByText('Ja, auch für die Außenlager.')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Nachricht an #lager' }) as HTMLInputElement).value).toBe('');
  });

  test('a message that reached the server without an answer is not stored twice when sent again', async () => {
    const user = userEvent.setup();
    const keys: string[] = [];
    // The reads that got their answer: a read sent is not yet a read shown.
    const answered: string[] = [];
    // The answers to the sends are lost, and the line is down for the reads.
    let loseAnswers = false;
    let lineDown = false;
    const lossy =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        if (init.method !== 'POST' || !url.endsWith('/messages')) {
          // The reload after a write without an answer fails too, until the
          // line is back: it must not show the message before the retry.
          if (lineDown && init.method === 'GET') throw new TypeError('network down');
          if (init.method !== 'GET') return fetch(url, init);
          const response = await fetch(url, init);
          answered.push(url);
          return response;
        }
        keys.push(new Headers(init.headers).get('Idempotency-Key') ?? '');
        const response = await fetch(url, init);
        // Stored, but the answer is lost: on each of the client's own retries too.
        if (loseAnswers) throw new TypeError('network down');
        return response;
      };
    // No jitter: the client's own retries go out at once, not after up to
    // 0.9 s of wall time each, so nothing races the click below.
    const { runtime } = renderConsole('/chat/lager', { wrap: lossy, random: () => 0 });
    const box = await screen.findByRole('textbox', { name: 'Nachricht an #lager' });
    loseAnswers = true;
    lineDown = true;
    await user.type(box, 'Einmal, bitte.{Enter}');
    expect(await screen.findByText(/^Nicht gesendet/)).toBeTruthy();
    const tries = keys.length;
    loseAnswers = false;
    await user.click(screen.getByRole('button', { name: 'Erneut senden' }));
    // On a boolean or a number, never on an element: a failed expect on an
    // element prints the whole happy-dom node, which took seconds per try.
    await waitFor(() => expect(keys.length).toBe(tries + 1));
    expect(new Set(keys).size).toBe(1);
    await waitFor(() => expect(screen.queryByText(/^Nicht gesendet/) === null).toBe(true));
    // The line is back: the channel read from the server shows it once.
    lineDown = false;
    const before = answered.length;
    act(() => runtime.cache.invalidate('/api/v1/chat/channels/lager/messages'));
    await waitFor(() => expect(answered.length).toBeGreaterThan(before));
    // Rendered from that read, not from the outbox: the row has its time,
    // not "gesendet", which only the outbox says.
    const rows = () => screen.queryAllByText('Einmal, bitte.').map((text) => text.closest('li')?.textContent ?? '');
    await waitFor(() => expect(rows().length === 1 && !rows()[0]?.includes('gesendet')).toBe(true));
  }, 20_000);

  test('an unknown channel says so', async () => {
    renderConsole('/chat/nirgends');
    expect(await screen.findByRole('heading', { name: 'Kanal nicht gefunden', level: 1 })).toBeTruthy();
  });

  test('has no axe violations', async () => {
    renderConsole('/chat/mara-b2b');
    await screen.findByText('Wo ist das Limit für Freigaben definiert?');
    expect(await a11yViolations()).toEqual([]);
  });
});

/** Holds the channel's sends until `release()`; `refuse` answers them with a 400 instead. */
function heldSends() {
  let release = (): void => undefined;
  let refuse = false;
  const bodies: unknown[] = [];
  const gate = new Promise<void>((resolve) => (release = resolve));
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) => {
      if (init.method !== 'POST' || !url.endsWith('/messages')) return fetch(url, init);
      bodies.push(typeof init.body === 'string' ? JSON.parse(init.body) : undefined);
      if (refuse) return new Response(JSON.stringify({ error: { code: 'invalid', message: 'no', requestId: 'r' } }), { status: 400 });
      await gate;
      return fetch(url, init);
    };
  return { wrap, bodies, release: () => release(), refuse: (on: boolean) => (refuse = on) };
}

describe('Channel, sending', () => {
  test('a message shows at once as being sent, and as sent when the server has it', async () => {
    const user = userEvent.setup();
    const held = heldSends();
    renderConsole('/chat/lager', { wrap: held.wrap });
    await user.type(await screen.findByRole('textbox', { name: 'Nachricht an #lager' }), 'Gleich da.{Enter}');
    const row = (await screen.findByText('Gleich da.')).closest('li') as HTMLElement;
    expect(within(row).getByText('wird gesendet …')).toBeTruthy();
    held.release();
    // A boolean, not the element: a failed check that prints a DOM node holds the thread for seconds.
    await waitFor(() => expect(screen.getByText('Gleich da.').closest('li')?.textContent?.includes('wird gesendet')).toBe(false));
    expect(screen.getAllByText('Gleich da.')).toHaveLength(1);
  });

  test('a failed send stays as not sent, with the reason, and goes out on Erneut senden', async () => {
    const user = userEvent.setup();
    const held = heldSends();
    held.refuse(true);
    held.release();
    renderConsole('/chat/lager', { wrap: held.wrap });
    const field = await screen.findByRole('textbox', { name: 'Nachricht an #lager' });
    await user.type(field, 'Bitte prüfen.{Enter}');
    expect(await screen.findByText('Nicht gesendet · Die Eingabe passt nicht · bitte prüfen.')).toBeTruthy();
    expect((field as HTMLInputElement).value).toBe('');
    held.refuse(false);
    await user.click(screen.getByRole('button', { name: 'Erneut senden' }));
    await waitFor(() => expect(screen.queryByText(/^Nicht gesendet/) === null).toBe(true));
    expect(screen.getAllByText('Bitte prüfen.')).toHaveLength(1);
    expect(await a11yViolations()).toEqual([]);
  });

  test('Verwerfen drops a message that was not sent', async () => {
    const user = userEvent.setup();
    const held = heldSends();
    held.refuse(true);
    renderConsole('/chat/lager', { wrap: held.wrap });
    await user.type(await screen.findByRole('textbox', { name: 'Nachricht an #lager' }), 'Doch nicht.{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Verwerfen' }));
    expect(screen.queryByText('Doch nicht.')).toBeNull();
    expect(window.sessionStorage.getItem('loopfactory.outbox.lager')).toBeNull();
  });

  test('a draft belongs to its channel and outlives a reload; a message not sent comes back after one', async () => {
    const user = userEvent.setup();
    const held = heldSends();
    held.refuse(true);
    const first = renderConsole('/chat/lager', { wrap: held.wrap });
    await user.type(await screen.findByRole('textbox', { name: 'Nachricht an #lager' }), 'Nicht angekommen.{Enter}');
    await screen.findByText(/^Nicht gesendet/);
    await user.type(screen.getByRole('textbox', { name: 'Nachricht an #lager' }), 'Halb geschrieben');
    await user.click(screen.getByRole('link', { name: /^shop/ }));
    const shop = await screen.findByRole('textbox', { name: 'Nachricht an #shop' });
    expect((shop as HTMLInputElement).value).toBe('');
    await user.click(screen.getByRole('link', { name: /^lager/ }));
    expect(((await screen.findByRole('textbox', { name: 'Nachricht an #lager' })) as HTMLInputElement).value).toBe('Halb geschrieben');

    // A reload: the page goes, sessionStorage stays.
    first.unmount();
    renderConsole('/chat/lager');
    expect(((await screen.findByRole('textbox', { name: 'Nachricht an #lager' })) as HTMLInputElement).value).toBe('Halb geschrieben');
    const unsent = (await screen.findByText('Nicht angekommen.')).closest('li') as HTMLElement;
    expect(within(unsent).getByText('Nicht gesendet · Nicht bestätigt')).toBeTruthy();
    await user.click(within(unsent).getByRole('button', { name: 'Erneut senden' }));
    await waitFor(() => expect(screen.queryByText(/^Nicht gesendet/) === null).toBe(true));
    expect(screen.getAllByText('Nicht angekommen.')).toHaveLength(1);
  });

  test('j and k move through the messages; r answers the focused one in its thread, Escape leaves the thread', async () => {
    const user = userEvent.setup();
    const held = heldSends();
    held.release();
    renderConsole('/chat/mara-b2b', { wrap: held.wrap });
    await screen.findByText('Wo ist das Limit für Freigaben definiert?');
    await user.keyboard('k');
    expect(document.activeElement?.id).toBe('msg-m-mara-b2b-7');
    await user.keyboard('kk');
    expect(document.activeElement?.id).toBe('msg-m-mara-b2b-5');
    await user.keyboard('r');
    const field = await screen.findByRole('textbox', { name: 'Antwort an Lea Kranz im Thread' });
    expect(document.activeElement).toBe(field);
    // In the field, r and j are text.
    await user.keyboard('rj{Escape}');
    expect(screen.getByRole('textbox', { name: 'Nachricht an #mara-b2b' })).toBe(field);
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    await user.keyboard('kr');
    await user.type(await screen.findByRole('textbox', { name: /^Antwort an/ }), ' – passt.{Enter}');
    await waitFor(() => expect(held.bodies).toHaveLength(1));
    expect(held.bodies[0]).toEqual({ text: 'rj – passt.', replyTo: expect.any(String) });
    expect(await screen.findByText('rj – passt.')).toBeTruthy();
  });

  test('k just after sending: the focus stays on the row when the server confirms it, and r answers it', async () => {
    const user = userEvent.setup();
    // The list that follows a send is held: until it comes, the row is the one of the outbox.
    let sent = false;
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const wrap =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        const messages = url.split('?')[0]?.endsWith('/messages') === true;
        if (messages && init.method === 'POST') sent = true;
        else if (messages && sent) await gate;
        return fetch(url, init);
      };
    renderConsole('/chat/lager', { wrap });
    await user.type(await screen.findByRole('textbox', { name: 'Nachricht an #lager' }), 'Gleich da.{Enter}');
    const rowNow = () => screen.getByText('Gleich da.').closest('li') as HTMLElement;
    await waitFor(() => expect(rowNow().textContent?.includes('gesendet') && !rowNow().textContent?.includes('wird gesendet')).toBe(true));
    const outgoing = rowNow();
    // Out of the field, k focuses the newest message.
    act(() => (document.activeElement as HTMLElement).blur());
    await user.keyboard('k');
    expect(document.activeElement === outgoing).toBe(true);
    release();
    await waitFor(() => expect(rowNow() !== outgoing).toBe(true));
    expect(document.activeElement === rowNow()).toBe(true);
    expect(rowNow().id).toBe(outgoing.id);
    await user.keyboard('r');
    const field = await screen.findByRole('textbox', { name: /^Antwort an / });
    expect(document.activeElement === field).toBe(true);
  });

  test('typing on after sending: the field keeps the focus when the server confirms the message', async () => {
    const user = userEvent.setup();
    let sent = false;
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const wrap =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        const messages = url.split('?')[0]?.endsWith('/messages') === true;
        if (messages && init.method === 'POST') sent = true;
        else if (messages && sent) await gate;
        return fetch(url, init);
      };
    renderConsole('/chat/lager', { wrap });
    const field = await screen.findByRole('textbox', { name: 'Nachricht an #lager' });
    await user.type(field, 'Gleich da.{Enter}');
    const rowNow = () => screen.getByText('Gleich da.').closest('li') as HTMLElement;
    await waitFor(() => expect(rowNow().textContent?.includes('gesendet') && !rowNow().textContent?.includes('wird gesendet')).toBe(true));
    const outgoing = rowNow();
    await user.keyboard('Und noch');
    release();
    await waitFor(() => expect(rowNow() !== outgoing).toBe(true));
    expect(document.activeElement === field).toBe(true);
    await user.keyboard(' etwas.');
    expect((field as HTMLInputElement).value).toBe('Und noch etwas.');
  });

  test('Antworten, by mouse or touch, answers a message in its thread as r does', async () => {
    const user = userEvent.setup();
    const held = heldSends();
    held.release();
    renderConsole('/chat/mara-b2b', { wrap: held.wrap });
    await screen.findByText('Wo ist das Limit für Freigaben definiert?');
    const row = document.getElementById('msg-m-mara-b2b-5') as HTMLElement;
    // The name starts with what it shows, and says whom it answers.
    await user.click(within(row).getByRole('button', { name: 'Antworten an Lea Kranz im Thread' }));
    const field = await screen.findByRole('textbox', { name: 'Antwort an Lea Kranz im Thread' });
    expect(document.activeElement).toBe(field);
    await user.type(field, 'Per Klick.{Enter}');
    await waitFor(() => expect(held.bodies).toHaveLength(1));
    expect(held.bodies[0]).toEqual({ text: 'Per Klick.', replyTo: 'm-mara-b2b-5' });
  });
});

describe('Channel, reading', () => {
  test('the messages are a log; the unread line stands before the first message after the read mark', async () => {
    renderConsole('/chat/mara-b2b');
    await screen.findByText('Wo ist das Limit für Freigaben definiert?');
    const log = screen.getByRole('log', { name: 'Verlauf von #mara-b2b' });
    const rows = within(log).getAllByRole('listitem');
    const line = rows.findIndex((row) => row.textContent === 'Neu');
    expect(line).toBeGreaterThan(0);
    expect(rows[line + 1]?.id).toBe('msg-m-mara-b2b-6');
  });

  test('opening a channel sets its read mark to the newest message shown', async () => {
    const reads: string[] = [];
    const watch =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        if (init.method === 'PUT') reads.push(`${url} ${String(init.body)}`);
        return fetch(url, init);
      };
    renderConsole('/chat/mara-b2b', { wrap: watch });
    await waitFor(() => expect(reads).toContain('/api/v1/chat/channels/mara-b2b/read {"seq":"120"}'));
  });

  test('a channel opened in a hidden tab is marked read when the tab comes to the front', async () => {
    const reads: string[] = [];
    const watch =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        if (init.method === 'PUT') reads.push(url);
        return fetch(url, init);
      };
    const visibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    let state: DocumentVisibilityState = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    try {
      renderConsole('/chat/mara-b2b', { wrap: watch });
      await screen.findByText('Wo ist das Limit für Freigaben definiert?');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(reads).toEqual([]);
      state = 'visible';
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      await waitFor(() => expect(reads).toEqual(['/api/v1/chat/channels/mara-b2b/read']));
    } finally {
      delete (document as { visibilityState?: unknown }).visibilityState;
      if (visibility === undefined) Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    }
  });

  test('a poll brings a new message without moving anything: below the viewport, a pill says so', async () => {
    const user = userEvent.setup();
    const kai = someoneWrites();
    const { runtime } = renderConsole('/chat/lager', { wrap: kai.wrap });
    await screen.findByText('Läuft der Export auch für die Außenlager?');
    const before = within(screen.getByRole('log')).getAllByRole('listitem');
    // The end of the channel is below the viewport.
    const rect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return { ...rect.call(this), top: window.innerHeight + 400 };
    };
    const scrolls: unknown[] = [];
    const scrollTo = window.scrollTo;
    const intoView = HTMLElement.prototype.scrollIntoView;
    window.scrollTo = ((...args: unknown[]) => void scrolls.push(args)) as typeof window.scrollTo;
    HTMLElement.prototype.scrollIntoView = function (...args: unknown[]) {
      scrolls.push(args);
    };
    try {
      kai.write();
      // What the pulse does when the channel's lastSeq moved.
      runtime.cache.invalidate('/api/v1/chat/channels');
      expect(await screen.findByText('Ja, ab morgen.')).toBeTruthy();
      const after = within(screen.getByRole('log')).getAllByRole('listitem');
      expect(after).toHaveLength(before.length + 1);
      for (const [i, node] of before.entries()) expect(after[i]).toBe(node);
      expect(scrolls).toEqual([]);
      const pill = await screen.findByRole('button', { name: '1 neue Nachricht ↓' });
      await user.click(pill);
      expect(document.activeElement?.id).toBe('msg-m-lager-kai');
      expect(screen.queryByRole('button', { name: /neue Nachricht/ })).toBeNull();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
      HTMLElement.prototype.scrollIntoView = intoView;
      window.scrollTo = scrollTo;
    }
  });

  test('another tab sees a new message within the poll interval', async () => {
    const { clock, advance } = fakeClock();
    const kai = someoneWrites();
    const { runtime } = renderConsole('/chat/lager', { wrap: kai.wrap, clock, random: () => 0.5 });
    await screen.findByText('Läuft der Export auch für die Außenlager?');
    runtime.poller.start();
    await advance(0);
    await waitFor(() => expect(runtime.poller.current()).toBeDefined());
    kai.write();
    // The longest wait of a visible tab: 15 s unfocused, 4 s focused; random 0.5 is no jitter.
    await advance(15_000);
    expect(await screen.findByText('Ja, ab morgen.')).toBeTruthy();
  });
});

/**
 * Kai writes in #lager, as the server would show it: once `write()` is
 * called, the channel list, the pulse and the channel's messages have his
 * message.
 */
function someoneWrites() {
  let written = false;
  const message = {
    id: 'm-lager-kai',
    channel: 'lager',
    seq: '147',
    author: { id: 'u-kai', kind: 'human', name: 'Kai Brandt' },
    at: '2026-12-18T10:00:05Z',
    replies: 0,
    body: { type: 'text', text: 'Ja, ab morgen.', mentions: [] },
  };
  const moved = (channels: { id: string; lastSeq?: string }[]) => channels.map((c) => (c.id === 'lager' ? { ...c, lastSeq: '147', unread: 1 } : c));
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) => {
      if (!written || (init.method ?? 'GET') !== 'GET') return fetch(url, init);
      // The answers differ from the responder's: its ETags no longer hold.
      const headers = new Headers(init.headers);
      headers.delete('if-none-match');
      const response = await fetch(url, { ...init, headers });
      if (response.status !== 200) return response;
      const path = url.split('?')[0];
      const body = await response.json();
      if (path === '/api/v1/chat/channels/lager/messages') body.items = [...body.items, message];
      else if (path === '/api/v1/chat/channels') body.items = moved(body.items);
      else if (path === '/api/v1/pulse') body.channels = moved(body.channels);
      const answer = new Headers(response.headers);
      answer.set('etag', `"kai-${String(path)}"`);
      return new Response(JSON.stringify(body), { status: 200, headers: answer });
    };
  return { wrap, write: () => (written = true) };
}

/** `path` answers `status` with the error envelope until `heal()`. */
function failing(path: string, status: number, code: string) {
  let broken = true;
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) =>
      broken && url.split('?')[0] === path
        ? new Response(JSON.stringify({ error: { code, message: 'upstream text', requestId: 'req-k6d' } }), {
            status,
            headers: { 'content-type': 'application/json' },
          })
        : fetch(url, init);
  return { wrap, heal: () => (broken = false) };
}

describe('States of the chat (plan 3.2)', () => {
  test('Offen that fails says so with what still works, and loads again on Erneut versuchen', async () => {
    const user = userEvent.setup();
    const offen = failing('/api/v1/offen', 500, 'internal');
    renderConsole('/chat', { wrap: offen.wrap });
    expect(await screen.findByRole('heading', { name: 'Offen konnte nicht geladen werden', level: 2 })).toBeTruthy();
    expect(screen.getByText('Die Kanäle funktionieren weiter.')).toBeTruthy();
    expect(screen.getByText('req-k6d')).toBeTruthy();
    expect(screen.queryByText('upstream text')).toBeNull();
    expect(within(screen.getByRole('navigation', { name: 'Kanäle' })).getByRole('link', { name: /lager/ })).toBeTruthy();
    expect(await a11yViolations()).toEqual([]);
    offen.heal();
    await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(await screen.findByRole('heading', { name: 'Offen', level: 1 })).toBeTruthy();
  }, 20_000);

  test('channels the role may not read say so and who can change it', async () => {
    const channels = failing('/api/v1/chat/channels', 403, 'forbidden');
    renderConsole('/chat', { wrap: channels.wrap });
    expect(await screen.findByRole('heading', { name: 'Kein Zugriff auf die Kanäle', level: 2 })).toBeTruthy();
    expect(screen.getByText(/Ändern kann das: ein Owner deiner Organisation\./)).toBeTruthy();
  });

  test('a channel whose history fails keeps the composer and offers the retry', async () => {
    const history = failing('/api/v1/chat/channels/lager/messages', 504, 'timeout');
    renderConsole('/chat/lager', { wrap: history.wrap });
    expect(await screen.findByText('Der Verlauf konnte nicht geladen werden')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: /Nachricht an/ })).toBeTruthy();
    history.heal();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(await screen.findByText('Läuft der Export auch für die Außenlager?')).toBeTruthy();
  });

  test('Offen keeps its items while monitoring is down, with the line', async () => {
    const time = fakeClock();
    const pulse = structuredClone(scenario('demo')['pulse']) as { sections: Record<string, string> };
    pulse.sections['insight'] = 'unavailable';
    const { runtime } = renderConsole('/chat', { overrides: { pulse }, clock: time.clock });
    await mineList();
    runtime.poller.start();
    await act(() => time.advance(0));
    expect(await screen.findByText(/^Monitoring ist gerade nicht erreichbar · Stand \d\d:\d\d$/)).toBeTruthy();
    expect((await mineList()).getAllByRole('listitem')).toHaveLength(5);
  });
});
