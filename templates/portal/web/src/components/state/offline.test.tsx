import { afterEach, describe, expect, test } from 'bun:test';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MAX_BACKOFF_MS } from '@/api/pulse';
import type { FetchLike } from '@/dev/fixture-fetch';
import { a11yViolations, fakeClock, renderConsole } from '../../../test/render';

/** The pulse fails as told: `null` answers. */
function pulseFails() {
  let failure: 'network' | 401 | 503 | null = null;
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) => {
      if (failure === null || !url.startsWith('/api/v1/pulse')) return fetch(url, init);
      if (failure === 'network') throw new TypeError('Failed to fetch');
      return new Response('', { status: failure });
    };
  return { wrap, set: (next: typeof failure) => (failure = next) };
}

const line = () => screen.queryByText('Keine Verbindung · versuche es wieder');
const send = () => screen.getByRole('button', { name: 'Senden' });

async function channel(pulse: ReturnType<typeof pulseFails>) {
  const time = fakeClock();
  const view = renderConsole('/chat/lager', { wrap: pulse.wrap, clock: time.clock, random: () => 0.5 });
  await screen.findByRole('textbox', { name: /Nachricht an/ });
  view.runtime.poller.start();
  await act(() => time.advance(0));
  await waitFor(() => expect(view.runtime.poller.health().okAt).not.toBeNull());
  /** Lets at least `n` pulses happen, at the longest backoff and with their retries. */
  const pulses = async (n: number) => {
    for (let i = 0; i < n; i += 1) await act(() => time.advance(MAX_BACKOFF_MS * 1.2 + 1_000));
  };
  return { ...view, time, pulses };
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'onLine');
});

describe('Offline', () => {
  test('one failed pulse is no line; two are, send is disabled and the draft stays', async () => {
    const user = userEvent.setup();
    const pulse = pulseFails();
    const { runtime, time } = await channel(pulse);
    await user.type(screen.getByRole('textbox', { name: /Nachricht an/ }), 'Noch nicht fertig');
    pulse.set('network');
    await act(() => time.advance(runtime.poller.health().intervalMs * 1.2 + 1_000));
    expect(runtime.poller.health().failures).toBe(1);
    expect(line()).toBeNull();
    await act(() => time.advance(runtime.poller.health().intervalMs * 2.4 + 1_000));
    expect(runtime.poller.health().failures).toBe(2);
    expect(line()).toBeTruthy();
    expect(send()).toHaveProperty('disabled', true);
    expect(screen.getByText('Keine Verbindung · die Nachricht bleibt als Entwurf.')).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: /Nachricht an/ }), '{Enter}');
    expect(screen.getByRole('textbox', { name: /Nachricht an/ })).toHaveProperty('value', 'Noch nicht fertig');
    expect(sending()).toBe(false);
    expect(await a11yViolations()).toEqual([]);

    pulse.set(null);
    await act(() => time.advance(60_000));
    expect(runtime.poller.health().failures).toBe(0);
    expect(line()).toBeNull();
    expect(send()).toHaveProperty('disabled', false);
  }, 20_000);

  test('a gateway 503 counts; an answer that says no does not', async () => {
    const pulse = pulseFails();
    const { pulses } = await channel(pulse);
    pulse.set(401);
    await pulses(3);
    expect(line()).toBeNull();
    pulse.set(503);
    await pulses(3);
    expect(line()).toBeTruthy();
  }, 20_000);

  test('back online, the line goes at once, not after the backoff', async () => {
    const pulse = pulseFails();
    const { runtime, pulses, time } = await channel(pulse);
    pulse.set('network');
    await pulses(4);
    expect(line()).toBeTruthy();
    pulse.set(null);
    act(() => window.dispatchEvent(new Event('online')));
    // A second, not the minute the backoff has reached.
    await act(() => time.advance(1_000));
    expect(runtime.poller.health().failures).toBe(0);
    expect(line()).toBeNull();
    expect(send()).toHaveProperty('disabled', false);
  }, 20_000);

  test('the browser saying offline is enough', async () => {
    const pulse = pulseFails();
    await channel(pulse);
    expect(line()).toBeNull();
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    act(() => window.dispatchEvent(new Event('offline')));
    expect(line()).toBeTruthy();
    expect(send()).toHaveProperty('disabled', true);
    Reflect.deleteProperty(navigator, 'onLine');
    act(() => window.dispatchEvent(new Event('online')));
    expect(line()).toBeNull();
  });
});

/** Whether a message went out as "wird gesendet". */
function sending(): boolean {
  return screen.queryByText(/wird gesendet/) !== null;
}
