import { describe, expect, test } from 'bun:test';
import { act, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { a11yViolations, fakeClock, gated, renderConsole, renderInRuntime } from '../../../test/render';
import { Loading, SKELETON_DELAY_MS, SKELETON_MIN_MS } from './skeleton';

let finish: () => void = () => {};

function Probe() {
  const [loading, setLoading] = useState(true);
  finish = () => setLoading(false);
  return (
    <section aria-label="Probe">
      <Loading loading={loading} label="Probe" skeleton={<p>Skelett</p>}>
        <p>Daten</p>
      </Loading>
    </section>
  );
}

/** The probe at the fake clock's start, and a way to end its load. */
function probe() {
  const time = fakeClock();
  renderInRuntime(<Probe />, { clock: time.clock });
  return { ...time, done: () => act(() => finish()) };
}

const skeleton = () => screen.queryByText('Skelett');
const status = () => screen.getByRole('status').textContent;

describe('the skeleton, by a fake clock', () => {
  test('a load under 200 ms shows nothing new and announces nothing', async () => {
    const { advance, done } = probe();
    await act(() => advance(SKELETON_DELAY_MS - 1));
    expect(skeleton()).toBeNull();
    expect(screen.queryByText('Daten')).toBeNull();
    expect(status()).toBe('');
    done();
    await act(() => advance(1_000));
    expect(skeleton()).toBeNull();
    expect(screen.getByText('Daten')).toBeTruthy();
  });

  test('from 200 ms it shows, and stays 300 ms although the load ends sooner', async () => {
    const { advance, done } = probe();
    await act(() => advance(SKELETON_DELAY_MS));
    expect(skeleton()).toBeTruthy();
    expect(status()).toBe('Probe lädt …');
    expect(screen.getByRole('region', { name: 'Probe' }).firstElementChild?.getAttribute('aria-busy')).toBe('true');
    await act(() => advance(50));
    done();
    await act(() => advance(SKELETON_MIN_MS - 51));
    expect(skeleton()).toBeTruthy();
    expect(screen.queryByText('Daten')).toBeNull();
    await act(() => advance(1));
    expect(skeleton()).toBeNull();
    expect(screen.getByText('Daten')).toBeTruthy();
    expect(status()).toBe('');
    expect(screen.getByRole('region', { name: 'Probe' }).firstElementChild?.hasAttribute('aria-busy')).toBe(false);
  });

  test('a long load gives way to its data at once', async () => {
    const { advance, done } = probe();
    await act(() => advance(2_000));
    expect(skeleton()).toBeTruthy();
    done();
    await act(() => advance(0));
    expect(screen.getByText('Daten')).toBeTruthy();
  });
});

describe('one status announcement per load', () => {
  test('the chat loads once with one announcement; its polls announce nothing', async () => {
    const time = fakeClock();
    const gate = gated();
    const announced: string[] = [];
    const observer = new MutationObserver(() => {
      for (const node of document.querySelectorAll('[role="status"]')) {
        const text = node.textContent ?? '';
        if (text !== '' && announced.at(-1) !== text) announced.push(text);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    try {
      const { runtime } = renderConsole('/chat', { wrap: gate.wrap, clock: time.clock, random: () => 0.5 });
      // The session first: nothing of the shell, then its skeleton.
      await act(() => time.advance(SKELETON_DELAY_MS));
      expect(announced).toEqual(['Die Konsole lädt …']);
      gate.open();
      await act(() => time.advance(SKELETON_MIN_MS));
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Offen', level: 1 })).toBeTruthy());
      expect(document.querySelector('[aria-busy="true"]')).toBeNull();
      runtime.poller.start();
      for (let i = 0; i < 5; i += 1) await act(() => time.advance(4_000));
      expect(runtime.poller.health().okAt).not.toBeNull();
      // The chat answered within 200 ms of the session: no skeleton of its own.
      expect(announced).toEqual(['Die Konsole lädt …']);
    } finally {
      observer.disconnect();
    }
  });

  test('a slow chat shows its own skeleton once, with no axe findings', async () => {
    const time = fakeClock();
    const gate = gated();
    let session = false;
    let answered = 0;
    const wrap = (fetch: Parameters<typeof gate.wrap>[0]) => {
      const held = gate.wrap(fetch);
      return (url: string, init: RequestInit) =>
        url === '/api/v1/session' ? fetch(url, init).finally(() => (session = true)) : held(url, init).finally(() => (answered += 1));
    };
    renderConsole('/chat', { wrap, clock: time.clock });
    await act(() => time.advance(0));
    await waitFor(() => expect(session).toBe(true));
    await screen.findByRole('navigation', { name: 'Hauptnavigation' });
    await act(() => time.advance(SKELETON_DELAY_MS));
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toContain('Chat lädt …');
    expect(document.querySelector('main [aria-busy="true"]')).toBeTruthy();
    expect(await a11yViolations()).toEqual([]);
    gate.open();
    // The data is there; the skeleton holds until its 300 ms are up, then gives way.
    await waitFor(() => expect(answered).toBeGreaterThanOrEqual(3));
    await act(() => time.advance(0));
    expect(screen.queryByRole('heading', { name: 'Offen', level: 1 })).toBeNull();
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toContain('Chat lädt …');
    await act(() => time.advance(SKELETON_MIN_MS));
    expect(await screen.findByRole('heading', { name: 'Offen', level: 1 })).toBeTruthy();
    expect(screen.getAllByRole('status').map((s) => s.textContent)).not.toContain('Chat lädt …');
  }, 20_000);
});
