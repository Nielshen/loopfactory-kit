import { describe, expect, test } from 'bun:test';
import { act, screen } from '@testing-library/react';
import type { Snapshot } from '@/api/cache';
import { errorOf, fakeClock, renderInRuntime, scenario } from '../../../test/render';
import type { FetchLike } from '@/dev/fixture-fetch';
import { clockTime, Stale } from './stale';

const START = Date.parse('2026-12-18T10:00:00Z');

function snap(state: 'ready' | 'stale', at: number): Snapshot<unknown> {
  return { data: { items: [] }, state, at, error: state === 'stale' ? errorOf('internal') : null };
}

/** The pulse answers until `cut()`, then gets no answer. */
function cuttable() {
  let cut = false;
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) =>
      cut && url.startsWith('/api/v1/pulse') ? Promise.reject(new TypeError('Failed to fetch')) : fetch(url, init);
  return { wrap, cut: () => (cut = true) };
}

const mark = () => screen.queryByText(/^Stand /);

describe('Stale', () => {
  test('data the pulse vouches for is never stale, however old its answer', async () => {
    const time = fakeClock(START);
    const { runtime } = renderInRuntime(<Stale snapshot={snap('ready', START)} />, { clock: time.clock, random: () => 0.5 });
    runtime.poller.start();
    await act(() => time.advance(10 * 60_000));
    expect(runtime.poller.health().okAt).toBeGreaterThan(START + 9 * 60_000);
    expect(mark()).toBeNull();
  });

  test('"Stand" once the data is older than twice the poll interval; no mark for one missed poll', async () => {
    const time = fakeClock(START);
    const pulse = cuttable();
    const { runtime } = renderInRuntime(<Stale snapshot={snap('ready', START)} />, { wrap: pulse.wrap, clock: time.clock, random: () => 0.5 });
    runtime.poller.start();
    await act(() => time.advance(30_000));
    const { okAt, intervalMs } = runtime.poller.health();
    if (okAt === null) throw new Error('no pulse');
    pulse.cut();
    // One poll missed: the data is less than two intervals old.
    await act(() => time.advance(okAt + 2 * intervalMs - time.clock.now() - 10));
    expect(mark()).toBeNull();
    await act(() => time.advance(20));
    expect(mark()?.textContent).toBe(`Stand ${clockTime(okAt)}`);
  });

  test('data whose reload failed is as old as its answer, whatever the pulse says', async () => {
    const time = fakeClock(START);
    const { runtime } = renderInRuntime(<Stale snapshot={snap('stale', START)} />, { clock: time.clock, random: () => 0.5 });
    runtime.poller.start();
    const { intervalMs } = runtime.poller.health();
    await act(() => time.advance(2 * intervalMs + 1));
    expect(mark()?.textContent).toBe(`Stand ${clockTime(START)}`);
  });

  test('a pulse that says the source is stale does not vouch for its data', async () => {
    const time = fakeClock(START);
    const pulse = structuredClone(scenario('demo')['pulse']) as { sections: Record<string, string> };
    pulse.sections['chat'] = 'stale';
    const { runtime } = renderInRuntime(<Stale snapshot={snap('ready', START)} section="chat" />, { overrides: { pulse }, clock: time.clock, random: () => 0.5 });
    runtime.poller.start();
    await act(() => time.advance(60_000));
    expect(mark()?.textContent).toBe(`Stand ${clockTime(START)}`);
  });
});
