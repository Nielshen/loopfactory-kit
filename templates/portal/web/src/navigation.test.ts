import { describe, expect, test } from 'bun:test';
import { chatRoute, entries, entryHref, entryRoute, lastChannel, NAVIGATION, rememberChannel, sectionOf } from './navigation';
import { parsePath, RESERVED } from './router';

describe('Navigation entries', () => {
  test('each entry has a path that leads back to it', () => {
    for (const entry of NAVIGATION) {
      expect(parsePath(entryHref(entry))).toEqual(entryRoute(entry));
      expect(sectionOf(entryRoute(entry))).toBe(entry.place === 'top' ? entry.id : 'verwaltung');
    }
    expect(entryHref(NAVIGATION[0]!)).toBe('/chat');
  });

  test('no module or extension takes a path the table owns', () => {
    const owned = NAVIGATION.filter((e) => e.place === 'top' && e.origin !== 'core').map((e) => e.id);
    expect(owned.filter((id) => RESERVED.includes(id) || id === 'offen')).toEqual([]);
  });

  test('the features decide', () => {
    expect(entries('top', ['projects', 'chat']).map((e) => e.id)).toEqual(['chat', 'projekte']);
    expect(entries('verwaltung', ['team']).map((e) => e.id)).toEqual(['team']);
  });
});

describe('The last channel', () => {
  test('is Chat until there is one, then that channel', () => {
    expect(lastChannel()).toBeUndefined();
    expect(chatRoute()).toEqual({ name: 'chat' });
    rememberChannel('lager');
    expect(chatRoute()).toEqual({ name: 'channel', channel: 'lager' });
  });
});
