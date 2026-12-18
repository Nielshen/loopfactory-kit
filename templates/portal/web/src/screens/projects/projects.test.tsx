import { describe, expect, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { navigate } from '@/router';
import { a11yViolations, renderConsole, withFeatures } from '../../../test/render';
import { formatValue } from './monitoring';

const tabs = () => within(screen.getByRole('navigation', { name: 'Projekt' })).getAllByRole('link');
const card = (name: string) => screen.getByRole('heading', { name }).closest('article') as HTMLElement;

describe('Projekte', () => {
  test('the platform is pinned on top, then the apps', async () => {
    renderConsole('/projekte');
    await screen.findByRole('heading', { name: 'Apps · 3' });
    const groups = screen.getAllByRole('region');
    expect(groups.map((g) => within(g).getAllByRole('heading')[0]?.textContent)).toEqual(['Plattform', 'Apps · 3']);
    expect(within(groups[0] as HTMLElement).getByRole('heading', { name: 'Loopfactory-Plattform' })).toBeTruthy();
    const mara = card('Mara B2B');
    expect(within(mara).getByText('abe8b2c')).toBeTruthy();
    expect(within(mara).getByText('3 hinter dev')).toBeTruthy();
    expect(await within(mara).findByRole('link', { name: /# mara-b2b/ })).toBeTruthy();
    expect(within(mara).getByRole('link', { name: /# mara-b2b/ }).getAttribute('href')).toBe('/chat/mara-b2b');
    expect(within(card('Shop')).getByText('Störung')).toBeTruthy();
  });

  test('what waits on me shows on the project, and opens its channel', async () => {
    renderConsole('/projekte');
    const mara = await screen.findByRole('heading', { name: 'Mara B2B' });
    const link = await within(mara.closest('article') as HTMLElement).findByRole('link', { name: '3 offen' });
    expect(link.getAttribute('href')).toBe('/chat/mara-b2b');
  });

  test('has no axe violations', async () => {
    renderConsole('/projekte');
    await screen.findAllByRole('article');
    expect(await a11yViolations()).toEqual([]);
  });
});

describe('A project', () => {
  test('has the tabs its features give it, the same for an app and for the platform', async () => {
    renderConsole('/projekte/mara-b2b');
    await screen.findByRole('heading', { name: 'Mara B2B', level: 1 });
    expect(tabs().map((t) => t.textContent)).toEqual(['Überblick', 'Monitoring']);
    act(() => navigate('/projekte/plattform'));
    await screen.findByRole('heading', { name: 'Loopfactory-Plattform', level: 1 });
    expect(tabs().map((t) => t.textContent)).toEqual(['Überblick', 'Monitoring']);
  });

  test('a tab whose feature is off is neither a tab nor a route', async () => {
    renderConsole('/projekte/shop/monitoring', { overrides: withFeatures(['chat', 'offen', 'projects']) });
    expect(await screen.findByRole('heading', { name: 'Nicht gefunden', level: 1 })).toBeTruthy();
    act(() => navigate('/projekte/shop'));
    await screen.findByRole('heading', { name: 'Shop', level: 1 });
    expect(tabs().map((t) => t.textContent)).toEqual(['Überblick']);
  });

  test('tabs that wait for their capability are not routes', async () => {
    renderConsole('/projekte/shop/sicherheit');
    expect(await screen.findByRole('heading', { name: 'Nicht gefunden', level: 1 })).toBeTruthy();
  });

  test('deep links open project › tab', async () => {
    renderConsole('/projekte/mara-b2b/monitoring');
    expect(await screen.findByRole('list', { name: 'Kennzahlen' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Monitoring' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Überblick' }).getAttribute('href')).toBe('/projekte/mara-b2b');
  });

  test('environments run left to right: sandboxes, dev, prod, even when the source sends prod first', async () => {
    renderConsole('/projekte/mara-b2b');
    const list = await screen.findByRole('list', { name: 'Umgebungen von links nach rechts' });
    const tiles = within(list)
      .getAllByRole('article')
      .map((a) => a.getAttribute('aria-label')?.split(':')[0]);
    expect(tiles).toEqual(['pr-141', 'lk-teil', 'dev', 'prod']);
    const prod = within(list).getByRole('article', { name: /^prod:/ });
    expect(within(prod).getByText(/85b0f53/)).toBeTruthy();
    expect(within(prod).getByText('3 Commits hinter dev')).toBeTruthy();
  });

  test('the platform’s clusters show dev left of prod', async () => {
    renderConsole('/projekte/plattform');
    const list = await screen.findByRole('list', { name: 'Umgebungen von links nach rechts' });
    expect(within(list).getAllByRole('article').map((a) => a.getAttribute('aria-label')?.split(':')[0])).toEqual(['dev', 'prod']);
    expect(screen.getByRole('heading', { name: 'Cluster' })).toBeTruthy();
    expect(within(await screen.findByRole('region', { name: 'Apps auf der Plattform' })).getAllByRole('link')).toHaveLength(3);
  });

  test('Überblick lists the last deploys and what is open for me', async () => {
    renderConsole('/projekte/mara-b2b');
    const deploys = await screen.findByRole('region', { name: 'Letzte Deploys' });
    await waitFor(() => expect(within(deploys).getAllByRole('listitem')).toHaveLength(3));
    expect(within(deploys).getByText('Teillieferungen')).toBeTruthy();
    const open = await screen.findByRole('region', { name: 'Offen bei mir in Mara B2B' });
    await waitFor(() => expect(within(open).getAllByRole('link')).toHaveLength(2));
  });

  test('an unknown project says so', async () => {
    renderConsole('/projekte/nirgends');
    expect(await screen.findByRole('heading', { name: 'Projekt nicht gefunden', level: 1 })).toBeTruthy();
  });
});

describe('Monitoring', () => {
  test('shows the panels of prod and the project’s alerts; a firing alert marks its panel', async () => {
    renderConsole('/projekte/shop/monitoring');
    const panels = await screen.findByRole('list', { name: 'Kennzahlen' });
    expect(within(panels).getAllByRole('listitem').map((li) => li.firstChild?.textContent)).toEqual(['Anfragen', 'Fehlerquote', 'Antwortzeit p95', 'Speicher']);
    expect(within(panels).getAllByRole('listitem')[2]?.className).toContain('bg-warn-soft');
    const alerts = screen.getByRole('region', { name: 'Alarme' });
    expect(within(alerts).getByText('Checkout langsam')).toBeTruthy();
    expect(within(alerts).getByRole('img', { name: 'kritisch' })).toBeTruthy();
  });

  test('range and environment are part of what it reads', async () => {
    const user = userEvent.setup();
    const reads: string[] = [];
    const record =
      (fetch: FetchLike): FetchLike =>
      (url, init) => {
        reads.push(url);
        return fetch(url, init);
      };
    renderConsole('/projekte/shop/monitoring', { wrap: record });
    await screen.findByRole('list', { name: 'Kennzahlen' });
    await user.click(within(screen.getByRole('group', { name: 'Zeitraum' })).getByRole('button', { name: '24 h' }));
    await user.click(within(screen.getByRole('group', { name: 'Umgebung' })).getByRole('button', { name: 'dev' }));
    await waitFor(() => expect(reads).toContain('/api/v1/projects/shop/monitoring?env=dev&range=24h'));
    expect(reads).toContain('/api/v1/projects/shop/monitoring?env=prod&range=1h');
  });

  test('values read in their unit', () => {
    expect(formatValue(21.5, 'per-second')).toBe('21,5/s');
    expect(formatValue(0.0123, 'ratio')).toBe('1,23 %');
    expect(formatValue(0.9, 'seconds')).toBe('900 ms');
    expect(formatValue(2.5, 'seconds')).toBe('2,5 s');
    expect(formatValue(3 * 1024 ** 3, 'bytes')).toBe('3 GiB');
  });

  for (const project of ['mara-b2b', 'plattform']) {
    test(`has no axe violations on any tab of ${project}`, async () => {
      for (const tab of ['', '/monitoring']) {
        const view = renderConsole(`/projekte/${project}${tab}`);
        await screen.findByRole('navigation', { name: 'Projekt' });
        await waitFor(() => expect(screen.queryByText('Lädt …')).toBeNull());
        expect(await a11yViolations()).toEqual([]);
        view.unmount();
      }
    }, 20_000);
  }
});
