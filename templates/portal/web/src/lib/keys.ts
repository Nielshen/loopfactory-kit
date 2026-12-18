/**
 * The console's key map (plan section 3.3) and the engine that runs it.
 * The map is data: what a key does is said once here, the `?` overview
 * reads it, and a screen binds a row by its id. Single-key shortcuts are
 * off while a text field has focus and can be switched off in the account
 * menu (WCAG 2.1.4); `⌘K` / `Ctrl+K` has a modifier and always works.
 */

export type KeyId =
  | 'palette'
  | 'go-offen'
  | 'go-projekte'
  | 'go-channel'
  | 'help'
  | 'close'
  | 'next'
  | 'prev'
  | 'open'
  | 'done'
  | 'undo'
  | 'ignore'
  | 'answer'
  | 'reply'
  | 'prev-tab'
  | 'next-tab';

export type KeyGroup = 'Überall' | 'In Listen' | 'Im Projekt';

export interface KeyRow {
  readonly id: KeyId;
  /** `mod+k` is ⌘K on a Mac and Ctrl+K elsewhere; `g o` is g, then o. */
  readonly keys: readonly string[];
  readonly does: string;
  readonly group: KeyGroup;
  /**
   * Handled by the element that has focus (Enter on a row, Escape in a
   * dialog), not by the engine; shown when the row named here is bound,
   * or always when `true`.
   */
  readonly native?: KeyId | true;
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export const KEYMAP: readonly KeyRow[] = [
  { id: 'palette', keys: ['mod+k'], does: 'Gehe zu: Projekt, Kanal oder Tab', group: 'Überall' },
  { id: 'go-offen', keys: ['g o'], does: 'Offen', group: 'Überall' },
  { id: 'go-projekte', keys: ['g p'], does: 'Projekte', group: 'Überall' },
  { id: 'go-channel', keys: ['g c'], does: 'Letzter Kanal', group: 'Überall' },
  { id: 'help', keys: ['?'], does: 'Diese Übersicht', group: 'Überall' },
  { id: 'close', keys: ['Escape'], does: 'Schließt die Palette, den Thread oder diese Übersicht', group: 'Überall', native: true },
  { id: 'next', keys: ['j'], does: 'Nächste Zeile', group: 'In Listen' },
  { id: 'prev', keys: ['k'], does: 'Vorige Zeile', group: 'In Listen' },
  { id: 'open', keys: ['Enter'], does: 'Öffnet die Zeile', group: 'In Listen', native: 'next' },
  { id: 'done', keys: ['e'], does: 'Erledigt', group: 'In Listen' },
  { id: 'undo', keys: ['z'], does: 'Rückgängig', group: 'In Listen' },
  { id: 'ignore', keys: ['i'], does: 'Ignorieren', group: 'In Listen' },
  { id: 'answer', keys: DIGITS, does: 'Wählt eine Schnellantwort', group: 'In Listen' },
  { id: 'reply', keys: ['r'], does: 'Antwortet im Thread', group: 'In Listen' },
  { id: 'prev-tab', keys: ['['], does: 'Voriger Tab', group: 'Im Projekt' },
  { id: 'next-tab', keys: [']'], does: 'Nächster Tab', group: 'Im Projekt' },
];

/** The parts of a keyboard event the engine reads. */
export interface KeyEventLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly defaultPrevented?: boolean;
  readonly target: EventTarget | null;
  /** The browser's own word on AltGr, where it has one. */
  getModifierState?(key: string): boolean;
  preventDefault(): void;
}

/** Input types a person types into; a checkbox or a button is no text field. */
const NOT_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

/** Whether the target takes typed text: single keys must not fire there. */
export function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return !NOT_TEXT.has(target.type);
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return target.closest('[contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="searchbox"]') !== null;
}

/** Inside a menu or a dialog, keys belong to it: arrows, letters for type-ahead, Escape. */
function inWidget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[role="menu"], [role="listbox"], [role="dialog"], dialog') !== null;
}

export interface KeysOptions {
  /** Whether single-key shortcuts are on (the account menu's switch). */
  readonly enabled: () => boolean;
  readonly now?: () => number;
  /** How long the second key of a sequence such as `g o` may wait. */
  readonly sequenceMs?: number;
  /** A Mac keeps Ctrl+K for the text fields (kill line): there only ⌘K opens the palette. */
  readonly apple?: boolean;
}

export type KeyHandler = (key: string) => void;

export interface Keys {
  /** Binds a row of the map; the newest binding of an id wins until it is undone. */
  bind(id: KeyId, run: KeyHandler): () => void;
  /** Runs the binding the event names; `true` when it did (and the default was prevented). */
  handle(event: KeyEventLike): boolean;
  /** The ids that have a binding now. */
  bound(): ReadonlySet<KeyId>;
  /** Called after each bind and unbind. */
  subscribe(listener: () => void): () => void;
}

export function createKeys(options: KeysOptions): Keys {
  const now = options.now ?? (() => Date.now());
  const wait = options.sequenceMs ?? 1500;
  const apple = options.apple ?? isApple();
  const handlers = new Map<KeyId, KeyHandler[]>();
  const listeners = new Set<() => void>();
  let pending: { key: string; at: number } | null = null;

  const changed = () => {
    for (const listener of listeners) listener();
  };
  const runnable = (id: KeyId): KeyHandler | undefined => handlers.get(id)?.at(-1);
  const rowFor = (keys: string): KeyRow | undefined => KEYMAP.find((row) => row.native === undefined && row.keys.includes(keys) && runnable(row.id));
  const startsSequence = (key: string) =>
    KEYMAP.some((row) => row.native === undefined && runnable(row.id) && row.keys.some((k) => k.startsWith(`${key} `)));
  const fire = (row: KeyRow, key: string, event: KeyEventLike): boolean => {
    event.preventDefault();
    runnable(row.id)?.(key);
    return true;
  };

  return {
    bind(id, run) {
      const list = handlers.get(id) ?? [];
      list.push(run);
      handlers.set(id, list);
      changed();
      return () => {
        const at = list.lastIndexOf(run);
        if (at >= 0) list.splice(at, 1);
        if (list.length === 0) handlers.delete(id);
        changed();
      };
    },
    handle(event) {
      if (event.defaultPrevented || event.isComposing || event.key === 'Process' || event.key === 'Dead') return false;
      // AltGr (Ctrl+Alt on Windows) and Option on a Mac type characters such as [ and ] on German layouts;
      // a letter or a digit with Alt is a command of the browser or the system, never ours.
      const altGraph = event.getModifierState?.('AltGraph') ?? (event.ctrlKey && event.altKey && !event.metaKey);
      if (event.altKey && /^[a-z0-9]$/i.test(event.key)) return false;
      if ((event.metaKey || event.ctrlKey) && !altGraph) {
        if (event.altKey || event.shiftKey) return false;
        const mod = event.metaKey ? !event.ctrlKey : !apple && event.ctrlKey;
        const row = mod ? rowFor(`mod+${event.key.toLowerCase()}`) : undefined;
        return row === undefined ? false : fire(row, event.key, event);
      }
      const prefix = pending;
      pending = null;
      if (!options.enabled() || isTextField(event.target) || inWidget(event.target)) return false;
      if (prefix !== null && now() - prefix.at <= wait) {
        const row = rowFor(`${prefix.key} ${event.key}`);
        // An unknown second key ends the sequence and does nothing.
        return row === undefined ? false : fire(row, event.key, event);
      }
      if (startsSequence(event.key)) {
        pending = { key: event.key, at: now() };
        event.preventDefault();
        return true;
      }
      const row = rowFor(event.key);
      return row === undefined ? false : fire(row, event.key, event);
    },
    bound() {
      return new Set(handlers.keys());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const SWITCH = 'loopfactory.shortcuts';

/** Whether single-key shortcuts are on: on unless switched off in the account menu. */
export function storedShortcuts(): boolean {
  try {
    return window.localStorage.getItem(SWITCH) !== 'off';
  } catch {
    return true;
  }
}

export function storeShortcuts(on: boolean): void {
  try {
    if (on) window.localStorage.removeItem(SWITCH);
    else window.localStorage.setItem(SWITCH, 'off');
  } catch {
    // Private mode: the choice holds until the page reloads.
  }
}

/** Whether the device names the Command key: a Mac, an iPad or an iPhone. */
export function isApple(platform: string = navigator.platform || navigator.userAgent): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

const NAMES: Record<string, string> = { Escape: 'Esc', Enter: 'Enter' };

/** The caps of a key as it is printed: `mod+k` is `['⌘', 'K']` on a Mac, `g o` is `['g', 'o']`. */
export function keyCaps(keys: string, apple: boolean = isApple()): string[] {
  if (keys.startsWith('mod+')) return [apple ? '⌘' : 'Ctrl', keys.slice(4).toUpperCase()];
  return keys.split(' ').map((k) => NAMES[k] ?? k);
}

/** The keys of a row as one line for a screen reader or a title: `1 … 9`, `g dann o`. */
export function keysText(row: KeyRow, apple: boolean = isApple()): string {
  if (row.id === 'answer') return '1 bis 9';
  return row.keys.map((k) => (k.startsWith('mod+') ? keyCaps(k, apple).join(apple ? '' : '+') : keyCaps(k, apple).join(' dann '))).join(' oder ');
}
