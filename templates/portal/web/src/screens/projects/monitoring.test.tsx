import { describe, expect, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Alert, Deployment } from '@/api/gen';
import type { FetchLike } from '@/dev/fixture-fetch';
import { ariaSnapshot } from '../../../test/aria';
import { a11yViolations, failing, fakeClock, renderConsole, scenario } from '../../../test/render';
import { deployBefore, viewOf, worstByPanel } from './monitoring';

const panels = () => screen.findByRole('list', { name: 'Kennzahlen' });
const figures = async () => within(await panels()).getAllByRole('figure');
const lastValues = async () => (await figures()).map((f) => f.querySelector('strong')?.textContent);

function recording() {
  const reads: string[] = [];
  const wrap =
    (fetch: FetchLike): FetchLike =>
    (url, init) => {
      reads.push(url);
      return fetch(url, init);
    };
  return { wrap, reads };
}

describe('Monitoring', () => {
  test('each panel is a figure with an accessible name, its chart in words, and its values as a table', async () => {
    const user = userEvent.setup();
    renderConsole('/projekte/shop/monitoring');
    const all = await figures();
    expect(all.map((f) => f.getAttribute('aria-labelledby') && document.getElementById(f.getAttribute('aria-labelledby') as string)?.textContent)).toEqual([
      'Anfragen',
      'Fehlerquote',
      'Antwortzeit p95',
      'Speicher',
    ]);
    for (const [i, name] of ['Anfragen', 'Fehlerquote', 'Antwortzeit p95', 'Speicher'].entries()) {
      const figure = screen.getByRole('figure', { name });
      expect(figure).toBe(all[i] as HTMLElement);
      expect(within(figure).getByRole('img').getAttribute('aria-label')).toMatch(new RegExp(`^${name} in prod, letzte Stunde: zuletzt .+, höchstens .+, mindestens .+$`));
      await user.click(within(figure).getByText('Werte als Tabelle'));
      const table = await within(figure).findByRole('table', { name: `${name} in prod` });
      expect(within(table).getAllByRole('row')).toHaveLength(31);
    }
    expect(await a11yViolations()).toEqual([]);
  }, 20_000);

  test('a firing alert marks its panel and is named in words', async () => {
    renderConsole('/projekte/shop/monitoring');
    const p95 = within(await panels()).getByRole('figure', { name: 'Antwortzeit p95' });
    expect(p95.getAttribute('data-alert')).toBe('bad');
    expect(within(p95).getByText(/^Alarm seit (\d+\.\d+\. )?\d\d:\d\d$/)).toBeTruthy();
    expect(within(await panels()).getByRole('figure', { name: 'Anfragen' }).getAttribute('data-alert')).toBeNull();
    const alerts = screen.getByRole('region', { name: 'Alarme' });
    expect(within(alerts).getByText('Checkout langsam')).toBeTruthy();
    expect(within(alerts).getByText('kritisch')).toBeTruthy();
  });

  test('range and environment are in the address and in what it reads', async () => {
    const user = userEvent.setup();
    const { wrap, reads } = recording();
    renderConsole('/projekte/shop/monitoring', { wrap });
    await panels();
    await user.click(within(screen.getByRole('group', { name: 'Zeitraum' })).getByRole('button', { name: '24 h' }));
    await user.click(within(screen.getByRole('group', { name: 'Umgebung' })).getByRole('button', { name: 'dev' }));
    await waitFor(() => expect(reads).toContain('/api/v1/projects/shop/monitoring?env=dev&range=24h'));
    expect(reads).toContain('/api/v1/projects/shop/monitoring?env=prod&range=1h');
    expect(`${window.location.pathname}${window.location.search}`).toBe('/projekte/shop/monitoring?env=dev&range=24h');
    expect(within(await panels()).getByRole('figure', { name: 'Anfragen' }).querySelector('[role="img"]')?.getAttribute('aria-label')).toMatch(/^Anfragen in dev, letzte 24 Stunden/);
  });

  test('a link opens the environment and range it names; one it does not know falls back to prod and 1 h', async () => {
    const { wrap, reads } = recording();
    renderConsole('/projekte/shop/monitoring?env=dev&range=7d', { wrap });
    await panels();
    expect(reads).toContain('/api/v1/projects/shop/monitoring?env=dev&range=7d');
    expect(within(screen.getByRole('group', { name: 'Zeitraum' })).getByRole('button', { name: '7 T' }).getAttribute('aria-pressed')).toBe('true');
    const project = (scenario('demo')['projects'] as { items: Parameters<typeof viewOf>[0][] }).items.find((p) => p.id === 'shop');
    if (project === undefined) throw new Error('no shop');
    expect(viewOf(project, new URLSearchParams('env=nirgends&range=1y'))).toEqual({ env: 'prod', range: '1h' });
  });

  test('from an alert, the panel that shows it and the deploy before it are one link each', async () => {
    const deployments = structuredClone(scenario('demo')['deployments']) as { items: Deployment[] };
    const base = deployments.items.find((d) => d.project === 'shop') as Deployment;
    deployments.items = [
      { ...base, id: 'shop-prod-after', env: 'prod', at: '2026-03-02T08:50:00Z' },
      { ...base, id: 'shop-prod-before', env: 'prod', at: '2026-03-02T08:30:00Z' },
      ...deployments.items,
    ];
    renderConsole('/projekte/shop/monitoring', { overrides: { deployments } });
    const alert = (await screen.findByText('Checkout langsam')).closest('li') as HTMLElement;
    expect(alert.id).toBe('alert-fx-da-1');
    expect(within(alert).getByRole('link', { name: 'Kennzahl: Antwortzeit p95' }).getAttribute('href')).toBe('/projekte/shop/monitoring?env=prod#panel-http_p95');
    expect((await within(alert).findByRole('link', { name: 'Letzter Deploy in prod' })).getAttribute('href')).toBe('/projekte/shop#deploy-shop-prod-before');
  });

  test('two clicks from the alert card in the channel: the metric, then the last deploy', async () => {
    const user = userEvent.setup();
    renderConsole('/chat/shop');
    const card = (await screen.findByText('Checkout langsam')).closest('li') as HTMLElement;
    await user.click(within(card).getByRole('link', { name: 'Monitoring ↗' }));
    const p95 = within(await panels()).getByRole('figure', { name: 'Antwortzeit p95' });
    expect(p95.getAttribute('data-alert')).toBe('bad');
    const alert = document.getElementById('alert-fx-da-1') as HTMLElement;
    expect(alert.className).toContain('ring-2');
    // No deploy to prod on the page: the link opens prod's tile, which shows what runs there.
    await user.click(await within(alert).findByRole('link', { name: 'Letzter Deploy in prod' }));
    expect(await screen.findByRole('list', { name: 'Umgebungen von links nach rechts' })).toBeTruthy();
    expect(window.location.hash).toBe('#env-prod');
    expect(document.getElementById('env-prod')?.getAttribute('aria-label')).toMatch(/^prod:/);
  });

  test('the deploy before an alert: the newest to its environment at or before it fired, else the newest there', () => {
    const d = (id: string, env: string, at: string) => ({ id, env, at }) as Deployment;
    const list = [d('c', 'prod', '2026-03-02T09:00:00Z'), d('b', 'dev', '2026-03-02T08:10:00Z'), d('a', 'prod', '2026-03-02T08:00:00Z')];
    expect(deployBefore({ env: 'prod', since: '2026-03-02T08:30:00Z' }, list)?.id).toBe('a');
    // Only deploys after it on the page: none, so the row links to the environment's tile.
    expect(deployBefore({ env: 'prod', since: '2026-03-02T07:00:00Z' }, list)).toBeUndefined();
    expect(deployBefore({ env: 'dev', since: '2026-03-02T08:10:00Z' }, list)?.id).toBe('b');
    expect(deployBefore({ since: '2026-03-02T08:30:00Z' }, list)).toBeUndefined();
  });

  test('a panel with a warning and a critical alert is marked critical, whatever their order', () => {
    const alert = (id: string, severity: 'info' | 'warn' | 'bad', extra: Partial<Alert> = {}) =>
      ({ id, rule: id, severity, state: 'firing', title: id, env: 'prod', since: '2026-03-02T08:00:00Z', silenced: false, panel: 'http_5xx_rate', ...extra }) as Alert;
    expect(worstByPanel([alert('a', 'bad'), alert('b', 'warn')], 'prod').get('http_5xx_rate')?.id).toBe('a');
    expect(worstByPanel([alert('b', 'info'), alert('a', 'bad'), alert('c', 'warn')], 'prod').get('http_5xx_rate')?.id).toBe('a');
    expect(worstByPanel([alert('a', 'bad', { state: 'resolved' }), alert('b', 'warn', { env: 'dev' })], 'prod').size).toBe(0);
  });

  test('an alert that began on another day says its date, whatever the range', async () => {
    const monitoring = structuredClone(scenario('demo')['monitoring.shop']) as { alerts: { since: string }[] };
    for (const a of monitoring.alerts) a.since = '2026-02-12T14:02:00Z';
    renderConsole('/projekte/shop/monitoring', { overrides: { 'monitoring.shop': monitoring } });
    const alert = (await screen.findByText('Checkout langsam')).closest('li') as HTMLElement;
    expect(within(alert).getByText(/^12\.2\. \d\d:\d\d$/)).toBeTruthy();
    const p95 = within(await panels()).getByRole('figure', { name: 'Antwortzeit p95' });
    expect(within(p95).getByText(/^Alarm seit 12\.2\. \d\d:\d\d$/)).toBeTruthy();
  });

  test('a link to an alert scrolls to it once the lazy tab has loaded it', async () => {
    const scrolled: string[] = [];
    const intoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.id);
    };
    try {
      const user = userEvent.setup();
      renderConsole('/chat/shop');
      const card = (await screen.findByText('Checkout langsam')).closest('li') as HTMLElement;
      await user.click(within(card).getByRole('link', { name: 'Monitoring ↗' }));
      await waitFor(() => expect(scrolled).toContain('alert-fx-da-1'));
    } finally {
      HTMLElement.prototype.scrollIntoView = intoView;
    }
  });

  test('a cold load of an alert link scrolls to it too', async () => {
    const scrolled: string[] = [];
    const intoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.id);
    };
    try {
      renderConsole('/projekte/shop/monitoring?env=prod#alert-fx-da-1');
      await waitFor(() => expect(scrolled).toEqual(['alert-fx-da-1']));
    } finally {
      HTMLElement.prototype.scrollIntoView = intoView;
    }
  });

  for (const project of ['mara-b2b', 'plattform']) {
    test(`has no axe violations on any tab of ${project}`, async () => {
      for (const tab of ['', '/monitoring']) {
        const view = renderConsole(`/projekte/${project}${tab}`);
        await screen.findByRole('navigation', { name: 'Projekt' });
        if (tab !== '') await panels();
        else await screen.findByRole('list', { name: 'Umgebungen von links nach rechts' });
        expect(await a11yViolations()).toEqual([]);
        view.unmount();
      }
    }, 20_000);
  }

  test('its ARIA snapshot: the panels as named figures, the alert with its two links', async () => {
    renderConsole('/projekte/shop/monitoring');
    await panels();
    await within(screen.getByRole('region', { name: 'Alarme' })).findByRole('link', { name: 'Letzter Deploy in prod' });
    const main = screen.getByRole('main');
    expect(ariaSnapshot(main, { skip: { header: 'header' } })).toBe(
      [
        '- main',
        '  - status',
        '  - header',
        '  - heading "Kennzahlen" [level=2]',
        '  - group "Zeitraum"',
        '    - button "1 h" [pressed=true]',
        '    - button "24 h" [pressed=false]',
        '    - button "7 T" [pressed=false]',
        '  - group "Umgebung"',
        '    - button "dev" [pressed=false]',
        '    - button "prod" [pressed=true]',
        '  - status',
        '  - list "Kennzahlen"',
        '    - listitem',
        '      - figure "Anfragen"',
        '        - heading "Anfragen" [level=3]',
        '    - listitem',
        '      - figure "Fehlerquote"',
        '        - heading "Fehlerquote" [level=3]',
        '    - listitem',
        '      - figure "Antwortzeit p95"',
        '        - heading "Antwortzeit p95" [level=3]',
        '    - listitem',
        '      - figure "Speicher"',
        '        - heading "Speicher" [level=3]',
        '  - region "Alarme"',
        '    - heading "Alarme" [level=2]',
        '    - list',
        '      - listitem',
        '        - link "Kennzahl: Antwortzeit p95"',
        '        - link "Letzter Deploy in prod"',
      ].join('\n'),
    );
  });
});

describe('States of Monitoring (plan 3.2, 4.8)', () => {
  test('monitoring down: the panels keep their last values as stale, greyed, with the time they are from', async () => {
    const monitoring = failing('/api/v1/projects/shop/monitoring', 503, 'unavailable', { from: 'later' });
    const { runtime } = renderConsole('/projekte/shop/monitoring', { wrap: monitoring.wrap, random: () => 0 });
    await panels();
    const before = await lastValues();
    expect(before.every((v) => v !== undefined && v !== '–')).toBe(true);
    monitoring.breakNow();
    act(() => runtime.cache.invalidate('/api/v1/projects/shop/monitoring', true));
    expect(await screen.findByText(/^Monitoring ist gerade nicht erreichbar · Stand \d\d:\d\d$/)).toBeTruthy();
    expect(await lastValues()).toEqual(before);
    // On a boolean, never on an element: a failed expect on an element
    // prints the whole happy-dom node, which took seconds per try (K6b).
    await waitFor(() => expect(document.querySelector('[data-state="degraded"] .opacity-60') !== null).toBe(true));
    expect(within(screen.getByRole('region', { name: 'Alarme' })).getByText('Checkout langsam')).toBeTruthy();
    expect(await a11yViolations()).toEqual([]);
    monitoring.heal();
    act(() => runtime.cache.invalidate('/api/v1/projects/shop/monitoring', true));
    await waitFor(() => expect(screen.queryByText(/^Monitoring ist gerade nicht erreichbar/) === null).toBe(true));
  }, 20_000);

  test('the pulse says insight is down: the line, the values stay readable', async () => {
    const time = fakeClock();
    const pulse = structuredClone(scenario('demo')['pulse']) as { sections: Record<string, string> };
    pulse.sections['insight'] = 'unavailable';
    const { runtime } = renderConsole('/projekte/shop/monitoring', { overrides: { pulse }, clock: time.clock });
    await panels();
    runtime.poller.start();
    await act(() => time.advance(0));
    expect(await screen.findByText(/^Monitoring ist gerade nicht erreichbar · Stand \d\d:\d\d$/)).toBeTruthy();
    expect(document.querySelector('[data-state="degraded"] .opacity-60')).toBeNull();
    expect(await figures()).toHaveLength(4);
  });

  test('monitoring that fails on the first load says so; the tabs still work', async () => {
    const user = userEvent.setup();
    const monitoring = failing('/api/v1/projects/shop/monitoring', 500, 'internal');
    renderConsole('/projekte/shop/monitoring', { wrap: monitoring.wrap });
    expect(await screen.findByRole('heading', { name: 'Monitoring konnte nicht geladen werden', level: 2 })).toBeTruthy();
    expect(screen.getByText('Überblick und Chat funktionieren weiter.')).toBeTruthy();
    monitoring.heal();
    await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(await figures()).toHaveLength(4);
  });

  test('monitoring the role may not see says so', async () => {
    const monitoring = failing('/api/v1/projects/shop/monitoring', 403, 'forbidden');
    renderConsole('/projekte/shop/monitoring', { wrap: monitoring.wrap });
    expect(await screen.findByRole('heading', { name: 'Kein Zugriff auf das Monitoring', level: 2 })).toBeTruthy();
  });

  test('no alerts: a calm line, never a blank area', async () => {
    renderConsole('/projekte/lager/monitoring');
    const alerts = await screen.findByRole('region', { name: 'Alarme' });
    expect(within(alerts).getByText('Keine Alarme.')).toBeTruthy();
  });
});
