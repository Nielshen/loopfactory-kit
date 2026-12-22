/**
 * Apps that scale to zero and static websites through the whole console, in
 * the protocol's scenario `asleep`: one app asleep, one waking, one
 * switched off, one website. The BFF passes these fields through, which
 * `tests/routes_read.rs` holds it to; it only fills in absent links.
 */
import { describe, expect, test } from 'bun:test';
import { act, screen, within } from '@testing-library/react';
import world from '@loopfactory/console-protocol/v1/scenarios/asleep/delivery/projects.json';
import { a11yViolations, renderConsole } from '../../../test/render';
import type { FetchLike } from '@/dev/fixture-fetch';

const items = (world.exchanges[0]?.reply.value.items ?? []).map((p) => ({ links: [], ...p }));
const overrides = { projects: { items }, deployments: { items: [] } };
const card = async (name: string) => within((await screen.findByRole('heading', { name })).closest('article') as HTMLElement);

describe('the list', () => {
  test('says which app sleeps, wakes or is switched off; the website stands among them with its version and address', async () => {
    renderConsole('/projekte', { overrides });
    const asleep = (await card('Katalog')).getByText('schläft');
    expect(asleep.getAttribute('data-health')).toBe('ok');
    expect((await card('Kasse')).getByText('wacht auf')).toBeTruthy();
    expect((await card('Archiv')).getByText('aus')).toBeTruthy();
    const website = await card('Website');
    expect(website.getByText('gesund')).toBeTruthy();
    expect(website.getByText('0766f05 · 2 hinter dev')).toBeTruthy();
    expect(website.getByRole('link', { name: /website\.nordwerk\.test/ }).getAttribute('href')).toBe('https://website.nordwerk.test');
    expect(await a11yViolations()).toEqual([]);
  });

  test('a prod whose distance to dev is unknown shows its version, not "auf Stand"', async () => {
    renderConsole('/projekte', { overrides });
    expect((await card('Archiv')).queryByText('auf Stand')).toBeNull();
    expect((await card('Kasse')).getByText('auf Stand')).toBeTruthy();
  });

  test('says "gesund" again once the app was opened', async () => {
    let opened = false;
    const wrap =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        if (!opened || url.split('?')[0] !== '/api/v1/projects') return fetch(url, init);
        const up = items.map((p) => ({ ...p, environments: p.environments.map((e) => ({ ...e, health: 'ok', status: { ready: true } })) }));
        return Response.json({ items: up }, { headers: { etag: '"up"' } });
      };
    const { runtime } = renderConsole('/projekte', { overrides, wrap });
    expect((await card('Katalog')).getByText('schläft')).toBeTruthy();
    opened = true;
    act(() => runtime.cache.invalidate('/api/v1/projects'));
    const heading = await screen.findByRole('heading', { name: 'Katalog' });
    expect(await within(heading.closest('article') as HTMLElement).findByText('gesund')).toBeTruthy();
  });
});

describe('a project', () => {
  const project = (id: string) => ({ ...overrides, project: items.find((p) => p.id === id) });

  test('asleep: header and tiles say so', async () => {
    renderConsole('/projekte/katalog', { overrides: project('katalog') });
    await screen.findByRole('list', { name: 'Umgebungen von links nach rechts' });
    // The header, dev and prod.
    expect(screen.getAllByText('schläft')).toHaveLength(3);
    expect(screen.queryByText(/nicht bereit/)).toBeNull();
  });

  test('a static website: its release, no digest, and no claim that it was never deployed', async () => {
    renderConsole('/projekte/website', { overrides: project('website') });
    expect(await screen.findByRole('article', { name: 'prod: Neue Startseite' })).toBeTruthy();
    expect(screen.getAllByText('statische Website')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Digest/ })).toBeNull();
    expect(await screen.findByText('Kein Verlauf')).toBeTruthy();
    expect(screen.queryByText('Noch keine Deploys')).toBeNull();
  });
});
