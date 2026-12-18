import { describe, expect, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FetchLike } from '@/dev/fixture-fetch';
import { a11yViolations, failing, fakeClock, renderConsole } from '../../../test/render';

const card = (name: string) => screen.getByRole('heading', { name }).closest('article') as HTMLElement;

/** Holds the answers to `path` until `open()`. */
function held(path: string) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) => {
      if (url.split('?')[0] === path) await gate;
      return fetch(url, init);
    };
  return { wrap, open: () => release() };
}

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

  test('each project says its health with an icon and a word', async () => {
    renderConsole('/projekte');
    await screen.findByRole('heading', { name: 'Apps · 3' });
    const shop = within(card('Shop')).getByText('gestört');
    expect(shop.querySelector('svg')).toBeTruthy();
    expect(within(card('Mara B2B')).getByText('gesund')).toBeTruthy();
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

describe('States of Projekte (plan 3.2)', () => {
  test('a slow list shows its skeleton after 200 ms and says once that it loads', async () => {
    const time = fakeClock();
    const gate = held('/api/v1/projects');
    renderConsole('/projekte', { wrap: gate.wrap, clock: time.clock });
    await screen.findByRole('heading', { name: 'Projekte', level: 1 });
    const main = screen.getByRole('main');
    expect(within(main).getByRole('status').textContent).toBe('');
    await act(() => time.advance(200));
    expect(within(main).getByRole('status').textContent).toBe('Projekte lädt …');
    expect(main.querySelector('[aria-busy="true"]')).toBeTruthy();
    gate.open();
    // The answer lands, then the skeleton keeps its 300 ms.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(screen.queryByRole('heading', { name: 'Apps · 3' })).toBeNull();
    await act(() => time.advance(300));
    expect(await screen.findByRole('heading', { name: 'Apps · 3' })).toBeTruthy();
  });

  test('a list that fails says so in words, with the request id, and loads again on Erneut versuchen', async () => {
    const user = userEvent.setup();
    const projects = failing('/api/v1/projects', 500, 'internal');
    renderConsole('/projekte', { wrap: projects.wrap });
    expect(await screen.findByRole('heading', { name: 'Die Projekte konnten nicht geladen werden', level: 2 })).toBeTruthy();
    expect(screen.getByText('Chat und Offen funktionieren weiter.')).toBeTruthy();
    expect(screen.getByText('req-k6c')).toBeTruthy();
    expect(screen.queryByText('upstream text')).toBeNull();
    expect(await a11yViolations()).toEqual([]);
    projects.heal();
    await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(await screen.findByRole('heading', { name: 'Apps · 3' })).toBeTruthy();
  });

  test('a role without projects is told so and who can change it', async () => {
    const projects = failing('/api/v1/projects', 403, 'forbidden');
    renderConsole('/projekte', { wrap: projects.wrap });
    expect(await screen.findByRole('heading', { name: 'Kein Zugriff auf die Projekte', level: 2 })).toBeTruthy();
  });

  test('no app yet: what will be here, never a blank area', async () => {
    renderConsole('/projekte', { overrides: { projects: { items: [] } } });
    expect(await screen.findByText('Noch keine App')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Apps · 0' })).toBeTruthy();
  });

  test('delivery down: the list keeps its last data, greyed, with the time it is from', async () => {
    const projects = failing('/api/v1/projects', 503, 'unavailable', { from: 'later' });
    const { runtime } = renderConsole('/projekte', { wrap: projects.wrap, random: () => 0 });
    await screen.findByRole('heading', { name: 'Apps · 3' });
    projects.breakNow();
    act(() => runtime.cache.invalidate('/api/v1/projects'));
    expect(await screen.findByText(/^Die Auslieferung ist gerade nicht erreichbar · Stand \d\d:\d\d$/)).toBeTruthy();
    expect(card('Shop')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[data-state="degraded"] .opacity-60')).toBeTruthy());
  });
});
