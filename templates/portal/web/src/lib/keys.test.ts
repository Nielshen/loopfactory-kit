import { describe, expect, test } from 'bun:test';
import { createKeys, isTextField, KEYMAP, keyCaps, keysText, storedShortcuts, storeShortcuts, type KeyEventLike } from './keys';

function press(key: string, init: Partial<Omit<KeyEventLike, 'preventDefault'>> = {}): KeyEventLike & { prevented: boolean } {
  const event = {
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: document.body,
    prevented: false,
    ...init,
    preventDefault() {
      event.prevented = true;
    },
  };
  return event;
}

function setup(enabled = true) {
  let now = 0;
  let on = enabled;
  const keys = createKeys({ enabled: () => on, now: () => now });
  const ran: string[] = [];
  return {
    keys,
    ran,
    advance: (ms: number) => {
      now += ms;
    },
    switchTo: (value: boolean) => {
      on = value;
    },
  };
}

describe('The key map', () => {
  test('holds the keys of section 3.3, each once', () => {
    const all = KEYMAP.flatMap((row) => row.keys);
    expect(new Set(all).size).toBe(all.length);
    for (const keys of ['mod+k', 'g o', 'g p', 'g c', 'j', 'k', 'Enter', 'e', 'z', 'i', '1', '9', 'r', 'Escape', '[', ']', '?']) {
      expect(all).toContain(keys);
    }
  });

  test('prints ⌘K on a Mac and Ctrl+K elsewhere', () => {
    expect(keyCaps('mod+k', true)).toEqual(['⌘', 'K']);
    expect(keyCaps('mod+k', false)).toEqual(['Ctrl', 'K']);
    expect(keyCaps('g o')).toEqual(['g', 'o']);
    const palette = KEYMAP.find((row) => row.id === 'palette');
    const answer = KEYMAP.find((row) => row.id === 'answer');
    const offen = KEYMAP.find((row) => row.id === 'go-offen');
    if (!palette || !answer || !offen) throw new Error('rows missing');
    expect(keysText(palette, false)).toBe('Ctrl+K');
    expect(keysText(answer)).toBe('1 bis 9');
    expect(keysText(offen)).toBe('g dann o');
  });
});

describe('The engine', () => {
  test('runs a single key and a sequence, and only what is bound', () => {
    const { keys, ran } = setup();
    expect(keys.handle(press('?'))).toBe(false);
    keys.bind('help', () => ran.push('help'));
    keys.bind('go-projekte', () => ran.push('projekte'));
    const event = press('?');
    expect(keys.handle(event)).toBe(true);
    expect(event.prevented).toBe(true);
    keys.handle(press('g'));
    keys.handle(press('p'));
    expect(ran).toEqual(['help', 'projekte']);
    // g o is not bound: g waits, o does nothing.
    keys.handle(press('g'));
    expect(keys.handle(press('o'))).toBe(false);
    expect(ran).toEqual(['help', 'projekte']);
  });

  test('a sequence waits 1.5 s for its second key', () => {
    const { keys, ran, advance } = setup();
    keys.bind('go-projekte', () => ran.push('projekte'));
    keys.handle(press('g'));
    advance(1600);
    keys.handle(press('p'));
    expect(ran).toEqual([]);
  });

  test('single keys are off in text fields and when switched off; ⌘K and Ctrl+K are not', () => {
    const { keys, ran, switchTo } = setup();
    keys.bind('help', () => ran.push('help'));
    keys.bind('palette', () => ran.push('palette'));
    const input = document.createElement('input');
    const area = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    document.body.append(input, area, editable);
    for (const target of [input, area, editable]) expect(keys.handle(press('?', { target }))).toBe(false);
    expect(keys.handle(press('k', { target: input, metaKey: true }))).toBe(true);
    expect(keys.handle(press('k', { target: area, ctrlKey: true }))).toBe(true);
    switchTo(false);
    expect(keys.handle(press('?'))).toBe(false);
    expect(keys.handle(press('k', { metaKey: true }))).toBe(true);
    expect(ran).toEqual(['palette', 'palette', 'palette']);
    document.body.replaceChildren();
  });

  test('a checkbox is no text field; a menu or a dialog keeps its own keys', () => {
    const box = document.createElement('input');
    box.type = 'checkbox';
    expect(isTextField(box)).toBe(false);
    const { keys, ran } = setup();
    keys.bind('next', () => ran.push('next'));
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    const item = document.createElement('div');
    menu.append(item);
    document.body.append(menu, box);
    expect(keys.handle(press('j', { target: item }))).toBe(false);
    expect(keys.handle(press('j', { target: box }))).toBe(true);
    expect(ran).toEqual(['next']);
    document.body.replaceChildren();
  });

  test('typing composition, other modifiers and a handled event pass by', () => {
    const { keys, ran } = setup();
    keys.bind('next', () => ran.push('next'));
    keys.bind('palette', () => ran.push('palette'));
    expect(keys.handle(press('j', { isComposing: true }))).toBe(false);
    expect(keys.handle(press('j', { ctrlKey: true }))).toBe(false);
    expect(keys.handle(press('k', { metaKey: true, altKey: true }))).toBe(false);
    expect(keys.handle(press('j', { defaultPrevented: true }))).toBe(false);
    expect(ran).toEqual([]);
  });

  test('[ and ] typed with AltGr or Option still count', () => {
    const { keys, ran } = setup();
    keys.bind('next-tab', () => ran.push(']'));
    keys.bind('prev-tab', () => ran.push('['));
    keys.handle(press(']', { ctrlKey: true, altKey: true }));
    keys.handle(press('[', { altKey: true }));
    expect(ran).toEqual([']', '[']);
  });

  test('the newest binding wins until it is undone; digits name the answer', () => {
    const { keys, ran } = setup();
    const changes: number[] = [];
    keys.subscribe(() => changes.push(keys.bound().size));
    const outer = keys.bind('answer', (key) => ran.push(`outer ${key}`));
    const inner = keys.bind('answer', (key) => ran.push(`inner ${key}`));
    keys.handle(press('3'));
    inner();
    keys.handle(press('7'));
    outer();
    expect(keys.handle(press('1'))).toBe(false);
    expect(ran).toEqual(['inner 3', 'outer 7']);
    expect(changes).toEqual([1, 1, 1, 0]);
  });
});

describe('Modifiers', () => {
  test('on a Mac only ⌘K opens the palette: Ctrl+K stays the text field\'s', () => {
    const keys = createKeys({ enabled: () => true, apple: true });
    const ran: string[] = [];
    keys.bind('palette', () => ran.push('palette'));
    expect(keys.handle(press('k', { ctrlKey: true }))).toBe(false);
    expect(keys.handle(press('k', { metaKey: true }))).toBe(true);
    const other = createKeys({ enabled: () => true, apple: false });
    other.bind('palette', () => ran.push('other'));
    expect(other.handle(press('k', { ctrlKey: true }))).toBe(true);
    expect(other.handle(press('k', { ctrlKey: true, metaKey: true }))).toBe(false);
    expect(ran).toEqual(['palette', 'other']);
  });

  test('Ctrl+Alt+letter and Alt+letter are no single keys', () => {
    const { keys, ran } = setup();
    keys.bind('prev', () => ran.push('prev'));
    keys.bind('next', () => ran.push('next'));
    expect(keys.handle(press('k', { ctrlKey: true, altKey: true, getModifierState: () => false }))).toBe(false);
    expect(keys.handle(press('k', { ctrlKey: true, altKey: true }))).toBe(false);
    expect(keys.handle(press('j', { altKey: true }))).toBe(false);
    expect(ran).toEqual([]);
  });
});

describe('The switch', () => {
  test('is on until switched off, and remembered', () => {
    expect(storedShortcuts()).toBe(true);
    storeShortcuts(false);
    expect(storedShortcuts()).toBe(false);
    storeShortcuts(true);
    expect(storedShortcuts()).toBe(true);
  });
});
