import { describe, expect, test } from 'bun:test';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Panel } from '@/api/gen';
import { since } from '@/lib/time';
import { a11yViolations } from '../../test/render';
import { describePanel, formatTime, formatValue, lastValue, linePath, panelAnchor, PanelFigure, timeOf } from './panel';

const panel: Panel = { name: 'http_p95', unit: 'seconds', start: '2026-03-02T08:00:00Z', stepSeconds: 120, values: [0.3, 0.32, null, 0.9, 0.85] };

describe('PanelFigure', () => {
  test('is a figure named by its title, its chart an image that says the values in words', async () => {
    render(
      <main>
        <PanelFigure panel={panel} env="prod" range="1h" />
      </main>,
    );
    const figure = screen.getByRole('figure', { name: 'Antwortzeit p95' });
    expect(figure.id).toBe(panelAnchor('http_p95'));
    expect(within(figure).getByText('850 ms')).toBeTruthy();
    expect(within(figure).getByRole('img').getAttribute('aria-label')).toBe(
      'Antwortzeit p95 in prod, letzte Stunde: zuletzt 850 ms, höchstens 900 ms, mindestens 300 ms',
    );
    expect(await a11yViolations()).toEqual([]);
  });

  test('has the values as a table, rows only once it is opened; a gap says so', async () => {
    const user = userEvent.setup();
    render(
      <main>
        <PanelFigure panel={panel} env="prod" range="1h" />
      </main>,
    );
    const figure = screen.getByRole('figure', { name: 'Antwortzeit p95' });
    expect(within(figure).queryByRole('table')).toBeNull();
    await user.click(within(figure).getByText('Werte als Tabelle'));
    const table = await within(figure).findByRole('table', { name: 'Antwortzeit p95 in prod' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => r.lastElementChild?.textContent)).toEqual(['300 ms', '320 ms', 'keine Daten', '900 ms', '850 ms']);
    expect(rows[0]?.firstElementChild?.textContent).toBe(formatTime(Date.parse('2026-03-02T08:00:00Z'), '1h'));
    expect(await a11yViolations()).toEqual([]);
  });

  test('a firing alert colours the panel and marks when it began', () => {
    render(<PanelFigure panel={panel} env="prod" range="1h" alert={{ severity: 'bad', since: '2026-03-02T08:06:00Z' }} />);
    const figure = screen.getByRole('figure', { name: 'Antwortzeit p95' });
    expect(figure.getAttribute('data-alert')).toBe('bad');
    expect(within(figure).getByText(`Alarm seit ${since('2026-03-02T08:06:00Z')}`)).toBeTruthy();
    expect(figure.querySelectorAll('svg line')).toHaveLength(2);
  });

  test('a panel without data says so instead of a value', () => {
    render(<PanelFigure panel={{ ...panel, values: [null, null] }} env="dev" range="7d" />);
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe('Antwortzeit p95 in dev, letzte 7 Tage: keine Daten');
    expect(screen.getByText('–')).toBeTruthy();
  });
});

describe('the panel helpers', () => {
  test('values read in their unit', () => {
    expect(formatValue(21.5, 'per-second')).toBe('21,5/s');
    expect(formatValue(0.0123, 'ratio')).toBe('1,23 %');
    expect(formatValue(0.9, 'seconds')).toBe('900 ms');
    expect(formatValue(2.5, 'seconds')).toBe('2,5 s');
    expect(formatValue(3 * 1024 ** 3, 'bytes')).toBe('3 GiB');
  });

  test('the line breaks at a gap, and a lone value is a dot', () => {
    expect(linePath([1, 2, null, 4, null])).toBe('M0.0 48.5 L75.0 34.0 M225.0 5.0 h0');
    expect(linePath([])).toBe('');
    expect(linePath([0, 0])).toBe('M0.0 63.0 L300.0 63.0');
  });

  test('times step from the start; a week shows the date', () => {
    expect(timeOf(panel, 2) - timeOf(panel, 0)).toBe(240_000);
    expect(formatTime(Date.parse('2026-03-02T08:00:00Z'), '7d')).toMatch(/^2\.3\. \d\d:\d\d$/);
    expect(lastValue([1, null])).toBe(1);
    expect(lastValue([])).toBeUndefined();
    expect(describePanel({ ...panel, name: 'http_rate', unit: 'per-second', values: [2] }, 'prod', '24h')).toBe(
      'Anfragen in prod, letzte 24 Stunden: zuletzt 2/s, höchstens 2/s, mindestens 2/s',
    );
  });
});
