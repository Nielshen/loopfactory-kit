import { GlobalRegistrator } from '@happy-dom/global-registrator';

// Bun's own fetch, before happy-dom replaces it: `native-xhr.ts` sends uploads with it.
(globalThis as { nativeFetch?: typeof fetch }).nativeFetch = globalThis.fetch;

GlobalRegistrator.register({ url: 'http://localhost/' });

const { afterEach } = await import('bun:test');
const { cleanup } = await import('@testing-library/react');
const { disposeRuntimes } = await import('./render');

afterEach(() => {
  cleanup();
  disposeRuntimes();
  window.history.replaceState(null, '', '/');
  window.sessionStorage.clear();
  window.localStorage.removeItem('loopfactory.shortcuts');
});
