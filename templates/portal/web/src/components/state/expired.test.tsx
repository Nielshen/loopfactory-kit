import { describe, expect, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { a11yViolations, fakeClock, renderConsole } from '../../../test/render';

const unauthenticated = () =>
  new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'no session', requestId: 'r' } }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });

/** The fixtures while signed in; 401 for everything from `end()` until `signIn()`. */
function session() {
  let ended = false;
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) =>
      ended ? unauthenticated() : fetch(url, init);
  return { wrap, end: () => (ended = true), signIn: () => (ended = false) };
}

const composer = () => screen.findByRole('textbox', { name: /Nachricht an/ });

describe('Session expired', () => {
  test('a dialog over the console keeps the draft, which is back after the sign-in', async () => {
    const user = userEvent.setup();
    const login = session();
    const before = renderConsole('/chat/lager', { wrap: login.wrap });
    await user.type(await composer(), 'Ein halber Gedanke');
    login.end();
    act(() => window.dispatchEvent(new Event('focus')));
    const dialog = await screen.findByRole('dialog', { name: 'Sitzung abgelaufen' });
    expect(within(dialog).getByText(/Entwürfe bleiben in diesem Tab erhalten/)).toBeTruthy();
    const link = within(dialog).getByRole('link', { name: 'Neu anmelden' });
    const target = new URL(link.getAttribute('href') ?? '', window.location.origin);
    expect(target.pathname).toBe('/auth/login');
    expect(target.searchParams.get('return_to')).toBe('/chat/lager');
    // It cannot be dismissed: without a session nothing would load.
    const cancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(await a11yViolations()).toEqual([]);
    before.unmount();

    // The sign-in returns to the place, in this tab: the draft is there again.
    login.signIn();
    renderConsole(target.searchParams.get('return_to') ?? '/', { wrap: login.wrap });
    expect(await composer()).toHaveProperty('value', 'Ein halber Gedanke');
  }, 20_000);

  test('a sign-in in another tab ends it: the next pulse that succeeds brings the session back', async () => {
    const time = fakeClock();
    const login = session();
    const { runtime } = renderConsole('/chat/lager', { wrap: login.wrap, clock: time.clock, random: () => 0.5 });
    await composer();
    runtime.poller.start();
    login.end();
    act(() => window.dispatchEvent(new Event('focus')));
    await act(() => time.advance(0));
    expect(await screen.findByRole('dialog', { name: 'Sitzung abgelaufen' })).toBeTruthy();
    login.signIn();
    await act(() => time.advance(70_000));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Sitzung abgelaufen' })).toBeNull());
    expect(await composer()).toBeTruthy();
  }, 20_000);

  test('a first visit without a session is the sign-in page, not the dialog', async () => {
    const login = session();
    login.end();
    renderConsole('/chat', { wrap: login.wrap });
    expect(await screen.findByRole('heading', { name: 'Nicht angemeldet', level: 1 })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
