import { describe, expect, mock, test } from 'bun:test';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { a11yViolations, renderConsole, renderInRuntime } from '../../../test/render';
import { NewBuildLine } from './new-build';

/** Answers carry another `Lf-Build` once `deploy()` was called. */
function deployable() {
  let deployed = false;
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) => {
      const response = await fetch(url, init);
      if (!deployed) return response;
      const headers = new Headers(response.headers);
      headers.set('lf-build', 'fx-demo-build-2');
      return new Response(response.body, { status: response.status, headers });
    };
  return { wrap, deploy: () => (deployed = true) };
}

describe('New build', () => {
  test('an answer of another build offers the reload, and nothing reloads on its own', async () => {
    const user = userEvent.setup();
    const reload = mock(() => {});
    const build = deployable();
    const { runtime } = renderInRuntime(
      <main>
        <NewBuildLine reload={reload} />
      </main>,
      { wrap: build.wrap },
    );
    await act(() => runtime.client.request('session'));
    expect(screen.queryByText('Neue Version')).toBeNull();
    build.deploy();
    await act(() => runtime.client.request('session'));
    expect(await screen.findByText('Neue Version')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Neu laden' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('a lazy chunk the new build no longer has offers the same', async () => {
    renderInRuntime(
      <main>
        <NewBuildLine reload={() => {}} />
      </main>,
    );
    act(() => window.dispatchEvent(new Event('vite:preloadError')));
    expect(screen.getByRole('button', { name: 'Neu laden' })).toBeTruthy();
  });

  test('in the shell it is a line above the navigation, with no axe findings', async () => {
    const build = deployable();
    renderConsole('/projekte', { wrap: build.wrap });
    await screen.findByRole('heading', { name: 'Projekte', level: 1 });
    build.deploy();
    act(() => window.dispatchEvent(new Event('focus')));
    const status = await waitFor(() => {
      const found = screen.getAllByRole('status').find((s) => s.textContent?.includes('Neue Version'));
      if (found === undefined) throw new Error('no line yet');
      return found;
    });
    expect(status.compareDocumentPosition(screen.getByRole('navigation', { name: 'Hauptnavigation' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await a11yViolations()).toEqual([]);
  }, 20_000);
});
