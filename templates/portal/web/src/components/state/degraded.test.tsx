import { describe, expect, test } from 'bun:test';
import { act, screen } from '@testing-library/react';
import { useState } from 'react';
import type { Snapshot } from '@/api/cache';
import { a11yViolations, errorOf, fakeClock, renderInRuntime, scenario } from '../../../test/render';
import { Degraded } from './degraded';
import { clockTime } from './stale';

const START = Date.parse('2026-12-18T10:00:00Z');
const data = { items: [] };

function view(snapshot: Snapshot<unknown>) {
  return (
    <section aria-label="Panels">
      <Degraded snapshot={snapshot} source="Monitoring" section="insight">
        <p>Letzte Werte</p>
      </Degraded>
    </section>
  );
}

describe('Degraded', () => {
  test('a source that answered keeps its section as it is', () => {
    renderInRuntime(view({ data, state: 'ready', at: START, error: null }));
    expect(screen.getByText('Letzte Werte')).toBeTruthy();
    expect(document.querySelector('[data-state="degraded"]')).toBeNull();
  });

  test('a reload that failed on a down source keeps the last data, greyed, with its time', async () => {
    renderInRuntime(view({ data, state: 'stale', at: START, error: errorOf('unavailable') }));
    expect(screen.getByText(`Monitoring ist gerade nicht erreichbar · Stand ${clockTime(START)}`)).toBeTruthy();
    expect(screen.getByText('Letzte Werte').parentElement?.className).toContain('opacity-60');
    expect(await a11yViolations()).toEqual([]);
  });

  test('a pulse that says the source is down: the line, but the data that still loads is not greyed', async () => {
    const time = fakeClock(START);
    const pulse = structuredClone(scenario('demo')['pulse']) as { sections: Record<string, string> };
    pulse.sections['insight'] = 'unavailable';
    const { runtime } = renderInRuntime(view({ data, state: 'ready', at: START, error: null }), { overrides: { pulse }, clock: time.clock });
    runtime.poller.start();
    await act(() => time.advance(0));
    expect(await screen.findByText(/^Monitoring ist gerade nicht erreichbar/)).toBeTruthy();
    expect(screen.getByText('Letzte Werte').parentElement?.className).not.toContain('opacity-60');
  });

  test('a source going down and up again keeps the section mounted, and the focus in it', async () => {
    let flip: (s: Snapshot<unknown>) => void = () => {};
    function Flipping() {
      const [snapshot, setSnapshot] = useState<Snapshot<unknown>>({ data, state: 'ready', at: START, error: null });
      flip = setSnapshot;
      return (
        <main>
          <Degraded snapshot={snapshot} source="Monitoring">
            <button type="button">Zeile</button>
          </Degraded>
        </main>
      );
    }
    renderInRuntime(<Flipping />);
    const row = screen.getByRole('button', { name: 'Zeile' });
    row.focus();
    act(() => flip({ data, state: 'stale', at: START, error: errorOf('unavailable') }));
    expect(document.querySelector('[data-state="degraded"]')).toBeTruthy();
    act(() => flip({ data, state: 'ready', at: START, error: null }));
    expect(screen.getByRole('button', { name: 'Zeile' })).toBe(row);
    expect(document.activeElement).toBe(row);
  });

  test('a failure of another kind is not a down source', () => {
    renderInRuntime(view({ data, state: 'stale', at: START, error: errorOf('internal') }));
    expect(document.querySelector('[data-state="degraded"]')).toBeNull();
  });
});
