/**
 * Browser notifications for a new "Bei mir" item (plan 3.6). Asked for
 * only from the account menu, never on load; shown only while a tab of
 * the console is open and not in front. A notification carries the item's
 * title and its projects, never message text, and the item's id as its
 * tag, so that two tabs show one. No sound.
 *
 * The opt-in is a preference in `localStorage`, like the theme; it holds
 * nothing of the tenant. It counts only while the browser grants the
 * permission.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { BallItem, Project } from '@/api/gen';

const KEY = 'loopfactory.notify';

export interface NotifySettings {
  /** The browser has the Notification API. */
  readonly supported: boolean;
  /** Opted in, and the browser allows it. */
  readonly on: boolean;
  /** The browser refuses: only its own settings can change that. */
  readonly blocked: boolean;
}

const listeners = new Set<() => void>();
let settings: NotifySettings | undefined;

function api(): typeof Notification | undefined {
  return typeof window !== 'undefined' && 'Notification' in window ? window.Notification : undefined;
}

function optedIn(): boolean {
  try {
    return window.localStorage.getItem(KEY) === 'on';
  } catch {
    return false;
  }
}

function read(): NotifySettings {
  const N = api();
  const permission = N?.permission ?? 'denied';
  const next = { supported: N !== undefined, on: N !== undefined && optedIn() && permission === 'granted', blocked: permission === 'denied' };
  if (settings?.supported === next.supported && settings.on === next.on && settings.blocked === next.blocked) return settings;
  settings = next;
  return next;
}

function changed(): void {
  for (const listener of listeners) listener();
}

/** The settings now; the same object until they change. */
export function notifySettings(): NotifySettings {
  return read();
}

/**
 * Turns notifications on or off. On asks the browser first, which shows
 * its prompt only from a user's click; a refusal leaves them off.
 */
export async function setNotify(on: boolean): Promise<NotifySettings> {
  const N = api();
  if (N === undefined) return notifySettings();
  let allowed = N.permission === 'granted';
  if (on && !allowed) allowed = (await N.requestPermission()) === 'granted';
  try {
    if (on && allowed) window.localStorage.setItem(KEY, 'on');
    else window.localStorage.removeItem(KEY);
  } catch {
    // Refused storage: it stays off.
  }
  changed();
  return notifySettings();
}

function subscribe(listener: () => void): () => void {
  // The opt-in of another tab, and a permission changed in the browser's settings when the user comes back:
  // heard while anyone listens, so the first to leave does not stop it for the rest.
  if (listeners.size === 0) {
    window.addEventListener('storage', changed);
    window.addEventListener('focus', changed);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener('storage', changed);
    window.removeEventListener('focus', changed);
  };
}

export function useNotifySettings(): NotifySettings {
  return useSyncExternalStore(subscribe, notifySettings);
}

/** The items with me in `items` that `seen` (the ids of those with me before) does not hold. */
export function newForMe(seen: ReadonlySet<string>, items: readonly BallItem[]): BallItem[] {
  return items.filter((item) => item.mine && !seen.has(item.id));
}

/** What a notification says: the item's title, and its projects by name. */
export function notification(item: BallItem, projects: readonly Project[]): { title: string; body: string } {
  const names = item.projects.map((id) => projects.find((p) => p.id === id)?.name ?? id);
  return { title: item.title, body: names.join(', ') };
}

/** Whether the user is looking at the console now: then the page itself shows what came. */
function inFront(doc: Document): boolean {
  return doc.visibilityState === 'visible' && doc.hasFocus();
}

/**
 * Notifies of each item with me that was not there before, once the list
 * has loaded once: the first list is what the user had, not what came.
 * `items` is `undefined` while unknown.
 */
export function useItemNotifications(items: readonly BallItem[] | undefined, projects: readonly Project[]): void {
  const seen = useRef<Set<string> | null>(null);
  const { on } = useNotifySettings();
  useEffect(() => {
    if (items === undefined) return;
    const before = seen.current;
    // Only the items with me: one handed back to me is news, though it was in the list.
    seen.current = new Set(items.filter((item) => item.mine).map((item) => item.id));
    const N = api();
    if (before === null || !on || N === undefined || N.permission !== 'granted' || inFront(document)) return;
    for (const item of newForMe(before, items)) {
      const { title, body } = notification(item, projects);
      new N(title, { body, tag: item.id, silent: true });
    }
  }, [items, projects, on]);
}
