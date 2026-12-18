import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { renderConsole, scenario } from '../../test/render';
import { newForMe } from './notify';

interface Shown {
  title: string;
  options: NotificationOptions | undefined;
}

/** The browser's Notification API, as a test double: `answer` is what the prompt answers. */
function fakeNotifications(start: NotificationPermission, answer: NotificationPermission) {
  const shown: Shown[] = [];
  let asked = 0;
  class FakeNotification {
    static permission: NotificationPermission = start;
    static async requestPermission(): Promise<NotificationPermission> {
      asked += 1;
      FakeNotification.permission = answer;
      return answer;
    }
    constructor(title: string, options?: NotificationOptions) {
      shown.push({ title, options });
    }
  }
  Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: FakeNotification });
  return { shown, asked: () => asked };
}

/** A new item with me appears in Offen once `arrive()` was called. */
function newItem() {
  let arrived = false;
  const item = {
    ...(scenario('demo')['offen'] as { items: Record<string, unknown>[] }).items.find((i) => i['mine'] === true),
    id: 'task-0000000000000new',
    title: 'Zertifikat läuft ab',
    projects: ['shop'],
  };
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) => {
      if (!arrived || url !== '/api/v1/offen') return fetch(url, init);
      const headers = new Headers(init.headers);
      headers.delete('if-none-match');
      const body = await (await fetch(url, { ...init, headers })).json();
      body.items = [item, ...body.items];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', etag: '"new"' } });
    };
  return { wrap, arrive: () => (arrived = true) };
}

const hasFocus = document.hasFocus.bind(document);

beforeEach(() => {
  // The console is in a tab behind another.
  document.hasFocus = () => false;
});

afterEach(() => {
  Reflect.deleteProperty(window, 'Notification');
  document.hasFocus = hasFocus;
  window.localStorage.removeItem('loopfactory.notify');
});

async function offen(wrap: (fetch: FetchLike) => FetchLike) {
  const view = renderConsole('/chat', { wrap });
  await screen.findByRole('heading', { name: 'Offen', level: 1 });
  return view;
}

describe('Browser notifications', () => {
  test('none without the opt-in, and nothing asks the browser on load', async () => {
    const browser = fakeNotifications('granted', 'granted');
    const item = newItem();
    const { runtime } = await offen(item.wrap);
    item.arrive();
    act(() => runtime.cache.invalidate('/api/v1/offen'));
    expect(await screen.findByText('Zertifikat läuft ab')).toBeTruthy();
    expect(browser.shown).toEqual([]);
    expect(browser.asked()).toBe(0);
  });

  test('after the opt-in in the account menu: one for a new item with me, with its title and project, no message text', async () => {
    const user = userEvent.setup();
    const browser = fakeNotifications('default', 'granted');
    const item = newItem();
    const { runtime } = await offen(item.wrap);
    await user.click(screen.getByRole('button', { name: /^Konto:/ }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Neues bei dir, nur solange ein Tab der Konsole offen ist.')).toBeTruthy();
    await user.click(within(menu).getByRole('menuitemcheckbox', { name: 'Im Browser benachrichtigen' }));
    expect(browser.asked()).toBe(1);
    // What was there before the opt-in is not news.
    expect(browser.shown).toEqual([]);
    item.arrive();
    act(() => runtime.cache.invalidate('/api/v1/offen'));
    await waitFor(() => expect(browser.shown).toHaveLength(1));
    expect(browser.shown[0]).toEqual({ title: 'Zertifikat läuft ab', options: { body: 'Shop', tag: 'task-0000000000000new', silent: true } });
  });

  test('an item already in the list that is handed to me is news too', async () => {
    const browser = fakeNotifications('granted', 'granted');
    window.localStorage.setItem('loopfactory.notify', 'on');
    let handed = false;
    const others = (scenario('demo')['offen'] as { items: { id: string; mine: boolean; title: string }[] }).items.find((i) => !i.mine);
    if (others === undefined) throw new Error('the demo has no item with others');
    const wrap =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        if (!handed || url !== '/api/v1/offen') return fetch(url, init);
        const headers = new Headers(init.headers);
        headers.delete('if-none-match');
        const body = await (await fetch(url, { ...init, headers })).json();
        body.items = body.items.map((i: { id: string }) => (i.id === others.id ? { ...i, mine: true } : i));
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', etag: '"handed"' } });
      };
    const { runtime } = await offen(wrap);
    handed = true;
    act(() => runtime.cache.invalidate('/api/v1/offen'));
    await waitFor(() => expect(browser.shown.map((n) => n.title)).toEqual([others.title]));
  });

  test('none while the console is in front: the page shows it', async () => {
    const browser = fakeNotifications('granted', 'granted');
    window.localStorage.setItem('loopfactory.notify', 'on');
    document.hasFocus = () => true;
    const item = newItem();
    const { runtime } = await offen(item.wrap);
    item.arrive();
    act(() => runtime.cache.invalidate('/api/v1/offen'));
    expect(await screen.findByText('Zertifikat läuft ab')).toBeTruthy();
    expect(browser.shown).toEqual([]);
  });

  test('a refused prompt leaves them off; a blocked browser says so', async () => {
    const user = userEvent.setup();
    const browser = fakeNotifications('default', 'denied');
    await offen((fetch) => fetch);
    await user.click(screen.getByRole('button', { name: /^Konto:/ }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitemcheckbox', { name: 'Im Browser benachrichtigen' }));
    expect(browser.asked()).toBe(1);
    expect(window.localStorage.getItem('loopfactory.notify')).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Konto:/ }));
    const blocked = within(await screen.findByRole('menu')).getByRole('menuitemcheckbox', { name: 'Im Browser blockiert' });
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
  });

  test('without the API there is nothing to switch on', async () => {
    const user = userEvent.setup();
    await offen((fetch) => fetch);
    await user.click(screen.getByRole('button', { name: /^Konto:/ }));
    expect(within(await screen.findByRole('menu')).queryByText('Benachrichtigungen')).toBeNull();
  });
});

describe('newForMe', () => {
  test('only items with me that were not there', () => {
    const items = (scenario('demo')['offen'] as { items: { id: string; mine: boolean }[] }).items as never[];
    const all = new Set((items as { id: string }[]).map((i) => i.id));
    expect(newForMe(all, items)).toEqual([]);
    const fresh = newForMe(new Set(), items) as { mine: boolean }[];
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every((i) => i.mine)).toBe(true);
  });
});
