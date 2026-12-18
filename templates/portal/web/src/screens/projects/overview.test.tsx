import { describe, expect, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ariaSnapshot } from '../../../test/aria';
import { a11yViolations, failing, renderConsole, scenario } from '../../../test/render';

const tileList = () => screen.findByRole('list', { name: 'Umgebungen von links nach rechts' });
const order = (list: HTMLElement) =>
  within(list)
    .getAllByRole('article')
    .map((a) => a.getAttribute('aria-label')?.split(':')[0]);

describe('Überblick', () => {
  test('environments run left to right: sandboxes, dev, prod, even when the source sends prod first', async () => {
    renderConsole('/projekte/mara-b2b');
    const list = await tileList();
    expect(order(list)).toEqual(['pr-141', 'lk-teil', 'dev', 'prod']);
    const prod = within(list).getByRole('article', { name: /^prod:/ });
    expect(within(prod).getByText('85b0f53')).toBeTruthy();
    expect(within(prod).getByText('3 Commits hinter dev')).toBeTruthy();
  });

  test('the order holds whatever order the source sends', async () => {
    const projects = structuredClone(scenario('demo')['projects']) as { items: { id: string; environments: unknown[] }[] };
    for (const p of projects.items) p.environments.reverse();
    renderConsole('/projekte/mara-b2b', { overrides: { projects } });
    // Sandboxes among themselves keep the source's order.
    expect(order(await tileList())).toEqual(['lk-teil', 'pr-141', 'dev', 'prod']);
  });

  test('the platform’s clusters show dev left of prod', async () => {
    renderConsole('/projekte/plattform');
    expect(order(await tileList())).toEqual(['dev', 'prod']);
    expect(screen.getByRole('heading', { name: 'Cluster' })).toBeTruthy();
    const apps = await screen.findByRole('region', { name: 'Apps auf der Plattform' });
    expect(within(apps).getAllByRole('link')).toHaveLength(3);
    expect(within(apps).getByText('gestört')).toBeTruthy();
  });

  test('each tile says its health with an icon and a word, and offers its commit and digest to copy', async () => {
    const user = userEvent.setup();
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    try {
      renderConsole('/projekte/shop');
      const prod = within(await tileList()).getByRole('article', { name: /^prod:/ });
      expect(within(prod).getByText('gestört').querySelector('svg')).toBeTruthy();
      await user.click(within(prod).getByRole('button', { name: 'Commit 5ec6f69 kopieren' }));
      await user.click(within(prod).getByRole('button', { name: /^Digest sha256:[0-9a-f]{12} kopieren$/ }));
      expect(copied[0]).toBe('5ec6f6914a3ad2d143cf21509367e9d41bd421be');
      expect(copied[1]).toMatch(/^sha256:[0-9a-f]{64}$/);
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  test('lists the last deploys and what is open for me', async () => {
    renderConsole('/projekte/mara-b2b');
    const deploys = await screen.findByRole('region', { name: 'Letzte Deploys' });
    await waitFor(() => expect(within(deploys).getAllByRole('listitem')).toHaveLength(3));
    expect(within(deploys).getByText('Teillieferungen')).toBeTruthy();
    expect(within(deploys).getAllByText('erfolgreich')).toHaveLength(3);
    expect(within(deploys).getByRole('button', { name: 'Commit abe8b2c kopieren' })).toBeTruthy();
    const open = await screen.findByRole('region', { name: 'Offen bei mir in Mara B2B' });
    await waitFor(() => expect(within(open).getAllByRole('link')).toHaveLength(2));
  });

  test('a link to an older deploy shows the list down to it', async () => {
    const deployments = structuredClone(scenario('demo')['deployments']) as { items: Record<string, unknown>[] };
    const template = deployments.items.find((d) => d['project'] === 'mara-b2b') as Record<string, unknown>;
    const older = Array.from({ length: 7 }, (_, i) => ({ ...template, id: `old-${i}`, env: 'dev', at: `2026-03-01T0${i}:00:00Z` }));
    deployments.items = [...deployments.items, ...older];
    renderConsole('/projekte/mara-b2b#deploy-old-5', { overrides: { deployments } });
    const deploys = await screen.findByRole('region', { name: 'Letzte Deploys' });
    await waitFor(() => expect(within(deploys).getAllByRole('listitem')).toHaveLength(9));
    expect(document.getElementById('deploy-old-5')?.className).toContain('ring-2');
  });

  test('deploys that fail to load say so in their card; the tiles stay', async () => {
    const user = userEvent.setup();
    const deployments = failing('/api/v1/projects/mara-b2b/deployments', 500, 'internal');
    renderConsole('/projekte/mara-b2b', { wrap: deployments.wrap });
    const card = await screen.findByRole('region', { name: 'Letzte Deploys' });
    expect(await within(card).findByText('Die Deploys konnten nicht geladen werden')).toBeTruthy();
    expect(await tileList()).toBeTruthy();
    deployments.heal();
    await user.click(within(card).getByRole('button', { name: 'Erneut versuchen' }));
    await waitFor(() => expect(within(card).getAllByRole('listitem')).toHaveLength(3));
  });

  test('a project without deploys yet says what will be there', async () => {
    renderConsole('/projekte/lager', { overrides: { deployments: { items: [] } } });
    const card = await screen.findByRole('region', { name: 'Letzte Deploys' });
    expect(await within(card).findByText('Noch keine Deploys')).toBeTruthy();
  });

  test('delivery down: the tiles keep their last data with the time it is from', async () => {
    const project = failing('/api/v1/projects/shop', 503, 'unavailable', { from: 'later' });
    const { runtime } = renderConsole('/projekte/shop', { wrap: project.wrap, random: () => 0 });
    await tileList();
    project.breakNow();
    act(() => runtime.cache.invalidate('/api/v1/projects/shop'));
    expect(await screen.findByText(/^Die Auslieferung ist gerade nicht erreichbar · Stand \d\d:\d\d$/)).toBeTruthy();
    expect(within(await tileList()).getByRole('article', { name: /^prod:/ })).toBeTruthy();
  });

  test('its ARIA snapshot: the tiles in order, each with its ids to copy', async () => {
    renderConsole('/projekte/shop');
    const list = await tileList();
    expect(ariaSnapshot(list)).toBe(
      [
        '- list "Umgebungen von links nach rechts"',
        '  - listitem',
        '    - button "Commit 7d20b5b kopieren"',
        '    - button "Digest sha256:51ba99ae5ba9 kopieren"',
        '    - link "dev.shop.loop.test ↗"',
        '  - listitem',
        '    - button "Commit 5ec6f69 kopieren"',
        '    - button "Digest sha256:05c32c463521 kopieren"',
        '    - link "shop.nordwerk.test ↗"',
      ].join('\n'),
    );
  });

  test('has no axe violations', async () => {
    renderConsole('/projekte/mara-b2b');
    const deploys = await screen.findByRole('region', { name: 'Letzte Deploys' });
    await waitFor(() => expect(within(deploys).getAllByRole('listitem')).toHaveLength(3));
    expect(await a11yViolations()).toEqual([]);
  });
});
