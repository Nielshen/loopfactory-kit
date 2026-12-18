import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { ClientDeps } from '@/api/client';
import { Console } from '@/console';
import { applyTheme, storedTheme } from '@/lib/theme';
import { createRuntime, RuntimeProvider } from '@/runtime';
import { FilesProvider, httpFilesSource } from '@/screens/files/source';
import './index.css';

const root = document.getElementById('root');
if (root === null) throw new Error('index.html needs <div id="root">');

applyTheme(storedTheme());

/**
 * The fetch under the client: the browser's, or in the `demo` mode (`dev:ui`
 * and `build:demo`) the fixture responder over `fixtures/api/v1/<scenario>`.
 * Vite replaces `import.meta.env.MODE` at build time, so the product build
 * holds neither `dev/` nor a fixture (`scripts/bundle-check.ts`).
 */
async function transport(): Promise<Partial<ClientDeps>> {
  if (import.meta.env.MODE !== 'demo') return {};
  const { fixtureFetch } = await import('./dev/fixtures');
  return { fetch: fixtureFetch(window.location.search).fetch };
}

void transport().then((deps) => {
  const runtime = createRuntime(deps);
  runtime.poller.start();
  createRoot(root).render(
    <StrictMode>
      <RuntimeProvider runtime={runtime}>
        <FilesProvider source={httpFilesSource()}>
          <Console />
        </FilesProvider>
      </RuntimeProvider>
    </StrictMode>,
  );
}, (error: unknown) => {
  root.textContent = `Die Konsole startet nicht: ${String(error)}`;
});
