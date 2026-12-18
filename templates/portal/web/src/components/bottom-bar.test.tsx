import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { a11yViolations, renderConsole, withFeatures } from '../../test/render';

const DEMO = ['chat', 'offen', 'projects', 'monitoring'];

interface HappyWindow {
  happyDOM: { setInnerWidth(width: number): void };
}

const setWidth = (width: number) => act(() => (window as unknown as HappyWindow).happyDOM.setInnerWidth(width));
const bar = () => screen.findByRole('navigation', { name: 'Schnellnavigation' });
const items = (nav: HTMLElement) => within(nav).getAllByRole('listitem').map((li) => li.textContent);

describe('The bottom bar on a phone', () => {
  beforeEach(() => setWidth(375));
  afterEach(() => setWidth(1024));

  test('Offen with its count, Projekte, Chat, Mehr; the current one is marked', async () => {
    renderConsole('/projekte');
    const nav = await bar();
    await waitFor(() => expect(items(nav)).toEqual(['Offen5 bei dir', 'Projekte', 'Chat', 'Mehr']));
    expect(within(nav).getByRole('link', { name: 'Projekte' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: /^Offen/ }).getAttribute('href')).toBe('/chat/offen');
  });

  test('has only what the session switches on', async () => {
    renderConsole('/chat', { overrides: withFeatures(['chat']) });
    const nav = await bar();
    expect(items(nav)).toEqual(['Chat', 'Mehr']);
    expect(within(nav).getByRole('link', { name: 'Chat' }).getAttribute('aria-current')).toBe('page');
  });

  test('Chat goes back to the last channel', async () => {
    const user = userEvent.setup();
    renderConsole('/chat/lager');
    const nav = await bar();
    await user.click(within(nav).getByRole('link', { name: /^Offen/ }));
    await waitFor(() => expect(window.location.pathname).toBe('/chat/offen'));
    expect(within(nav).getByRole('link', { name: 'Chat' }).getAttribute('href')).toBe('/chat/lager');
  });

  test('Mehr holds the other entries, Verwaltung and the palette', async () => {
    const user = userEvent.setup();
    renderConsole('/chat', { overrides: withFeatures([...DEMO, 'shop.orders', 'team']) });
    await user.click(within(await bar()).getByRole('button', { name: 'Mehr' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Gehe zu …', 'Bestellungen', 'Team & Zugriff']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Team & Zugriff' }));
    expect(await screen.findByRole('heading', { name: 'Team & Zugriff', level: 1 })).toBeTruthy();
    expect(window.location.pathname).toBe('/verwaltung/team');
    await user.click(within(await bar()).getByRole('button', { name: 'Mehr' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Gehe zu …' }));
    expect(await screen.findByRole('combobox', { name: 'Gehe zu' })).toBeTruthy();
  });

  test('has no axe violations', async () => {
    renderConsole('/chat/mara-b2b');
    await bar();
    await screen.findByText('Wo ist das Limit für Freigaben definiert?');
    expect(await a11yViolations()).toEqual([]);
  }, 20_000);
});

describe('On a wider screen', () => {
  test('there is no bottom bar, so a screen reader meets one navigation', async () => {
    renderConsole('/chat');
    await screen.findByRole('heading', { name: 'Offen', level: 1 });
    expect(screen.queryByRole('navigation', { name: 'Schnellnavigation' })).toBeNull();
    setWidth(375);
    expect(await bar()).toBeTruthy();
    setWidth(1024);
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Schnellnavigation' })).toBeNull());
  });
});
