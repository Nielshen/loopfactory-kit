import { afterEach, describe, expect, test } from 'bun:test';
import { applyTheme, storedTheme } from './theme';

// The theme must be on <html> before the first paint, or a dark choice
// flashes light. The CSP allows no inline script, so `public/theme.js` does
// it: a classic script in <head>, which the parser runs before it renders
// anything below it.
const web = new URL('../../', import.meta.url);
const read = (path: string) => Bun.file(new URL(path, web)).text();
const KEY = 'loopfactory.theme';

/** Runs public/theme.js as the browser would, against this document. */
async function runThemeJs(): Promise<void> {
  // oxlint-disable-next-line no-new-func -- the file under test, from this repo.
  new Function(await read('public/theme.js'))();
}

afterEach(() => {
  window.localStorage.removeItem(KEY);
  document.documentElement.className = '';
});

describe('the theme before the first paint', () => {
  test('index.html loads theme.js first in <head>, blocking, and declares both colour schemes', async () => {
    const doc = new DOMParser().parseFromString(await read('index.html'), 'text/html');
    const [first] = doc.querySelectorAll('script, link[rel="stylesheet"]');
    expect(first?.parentElement?.tagName).toBe('HEAD');
    expect(first?.getAttribute('src')).toBe('/theme.js');
    // A module, async or deferred script would run after the first paint.
    for (const attribute of ['type', 'async', 'defer']) expect(first?.hasAttribute(attribute)).toBe(false);
    expect(doc.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('light dark');
  });

  test('theme.js sets the class the app would set, for every stored choice', async () => {
    for (const stored of ['system', 'light', 'dark', 'sepia', null]) {
      if (stored === null) window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, stored);
      document.documentElement.className = '';
      await runThemeJs();
      const expected = document.createElement('html');
      applyTheme(storedTheme(), expected);
      expect([stored, document.documentElement.className]).toEqual([stored, expected.className]);
    }
    // The app reads the key theme.js reads.
    window.localStorage.setItem(KEY, 'dark');
    expect(storedTheme()).toBe('dark');
  });

  test('blocked storage leaves the system theme and throws nothing', async () => {
    const own = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    try {
      await runThemeJs();
      expect(document.documentElement.className).toBe('');
    } finally {
      if (own === undefined) delete (window as { localStorage?: Storage }).localStorage;
      else Object.defineProperty(window, 'localStorage', own);
    }
    expect(window.localStorage).toBeDefined();
  });
});
