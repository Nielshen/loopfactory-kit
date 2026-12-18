import { describe, expect, test } from 'bun:test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { a11yViolations, asSession, renderConsole, scenario, withFeatures } from '../../test/render';
import { paletteItems, search, type PaletteItem } from './palette';

const demo = scenario('demo');
const session = asSession(demo['session']);
const projects = (demo['projects'] as { items: [] }).items;
const channels = (demo['chat.channels'] as { items: [] }).items;
const labels = (items: readonly PaletteItem[]) => items.map((i) => i.label);

describe('What the palette offers', () => {
  test('sections, projects, channels and tabs the session switches on', () => {
    const items = paletteItems(session, projects, channels);
    expect(labels(items.filter((i) => i.group === 'Bereiche'))).toEqual(['Offen', 'Chat', 'Projekte']);
    expect(labels(items.filter((i) => i.group === 'Projekte'))).toEqual(['Loopfactory-Plattform', 'Mara B2B', 'Shop', 'Lager']);
    expect(labels(items.filter((i) => i.group === 'Kanäle'))).toContain('# mara-b2b');
    expect(labels(items.filter((i) => i.group === 'Tabs'))).toContain('Shop › Monitoring');
    expect(items.find((i) => i.label === 'Shop › Monitoring')?.target).toBe('/projekte/shop/monitoring');
    expect(items.find((i) => i.label === '# mara-b2b')?.target).toBe('/chat/mara-b2b');
  });

  test('nothing whose feature is off', () => {
    const items = paletteItems({ ...session, features: ['chat'] }, projects, channels);
    expect(items.some((i) => i.group === 'Projekte' || i.group === 'Tabs')).toBe(false);
    expect(labels(items.filter((i) => i.group === 'Bereiche'))).toEqual(['Chat']);
    const noMonitoring = paletteItems({ ...session, features: ['projects'] }, projects, channels);
    expect(noMonitoring.some((i) => i.group === 'Tabs' || i.group === 'Kanäle')).toBe(false);
  });

  test('search finds every word, starts first, and spells umlauts both ways', () => {
    const items = paletteItems(session, projects, channels);
    expect(labels(search(items, 'shop mon'))).toEqual(['Shop › Monitoring']);
    expect(labels(search(items, 'mara')).slice(0, 2)).toEqual(['Mara B2B', '# mara-b2b']);
    // In a group: a label that starts with the word, then one with a word that does, then the rest.
    const item = (label: string): PaletteItem => ({ id: label, group: 'Projekte', label, hint: 'App', icon: 'apps', target: '/x' });
    expect(labels(search(['Workshop', 'Alter Shop', 'Shop Neu'].map(item), 'shop'))).toEqual(['Shop Neu', 'Alter Shop', 'Workshop']);
    const withUmlaut: PaletteItem = { id: 'x', group: 'Bereiche', label: 'Größe', hint: 'Bereich', icon: 'apps', target: '/x' };
    expect(labels(search([withUmlaut], 'grosse'))).toEqual(['Größe']);
    expect(labels(search([withUmlaut], 'gro'))).toEqual(['Größe']);
    expect(search(items, 'zzz')).toEqual([]);
  });
});

const openPalette = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.keyboard('{Meta>}k{/Meta}');
  return screen.findByRole('combobox', { name: 'Gehe zu' });
};

describe('The palette', () => {
  test('⌘K opens it with focus in the input; arrows move the active option; Enter goes there', async () => {
    const user = userEvent.setup();
    renderConsole('/chat');
    await screen.findByRole('heading', { name: 'Offen', level: 1 });
    const input = await openPalette(user);
    expect(document.activeElement).toBe(input);
    const listbox = screen.getByRole('listbox', { name: 'Ziele' });
    expect(input.getAttribute('aria-controls')).toBe(listbox.id);
    await waitFor(() => expect(within(listbox).getAllByRole('option').length).toBeGreaterThan(10));
    await user.type(input, 'shop');
    const options = within(listbox).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['ShopApp', '# shopKanal', 'Shop › MonitoringTab']);
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id ?? '');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[2]?.id ?? '');
    expect(options[2]?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(input);
    await user.keyboard('{ArrowDown}');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id ?? '');
    await user.keyboard('{ArrowUp}{Enter}');
    await waitFor(() => expect(window.location.pathname).toBe('/projekte/shop/monitoring'));
    expect(screen.queryByRole('combobox', { name: 'Gehe zu' })).toBeNull();
    expect(await screen.findByRole('heading', { name: 'Shop', level: 1 })).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.id).toBe('inhalt'));
  });

  test('Escape closes it and gives focus back; Ctrl+K works from a text field', async () => {
    const user = userEvent.setup();
    renderConsole('/chat');
    const find = await screen.findByRole('textbox', { name: 'Kanal suchen' });
    await user.click(find);
    await user.keyboard('{Control>}k{/Control}');
    const input = await screen.findByRole('combobox', { name: 'Gehe zu' });
    await user.type(input, 'xyz');
    expect(screen.getByText('Nichts gefunden für „xyz“.')).toBeTruthy();
    expect(within(screen.getByRole('dialog', { name: 'Gehe zu' })).getByRole('status').textContent).toBe('0 Ziele');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Gehe zu' })).toBeNull());
    expect(document.activeElement).toBe(find);
    expect(window.location.pathname).toBe('/chat');
  });

  test('the button in the navigation opens it, and a click on an option goes there', async () => {
    const user = userEvent.setup();
    renderConsole('/projekte');
    await user.click(await screen.findByRole('button', { name: /Gehe zu/ }));
    const input = await screen.findByRole('combobox', { name: 'Gehe zu' });
    await user.type(input, 'releases');
    await user.click(await screen.findByRole('option', { name: /# releases/ }));
    await waitFor(() => expect(window.location.pathname).toBe('/chat/releases'));
  });

  test('offers only what the session has', async () => {
    const user = userEvent.setup();
    renderConsole('/chat', { overrides: withFeatures(['chat']) });
    await screen.findByRole('heading', { name: 'Chat', level: 1 });
    await openPalette(user);
    const listbox = screen.getByRole('listbox', { name: 'Ziele' });
    await waitFor(() => expect(within(listbox).getAllByRole('option').length).toBeGreaterThan(1));
    expect(within(listbox).getAllByRole('group').map((g) => g.getAttribute('aria-labelledby') && document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent)).toEqual(['Bereiche', 'Kanäle']);
  });

  test('has no axe violations while open', async () => {
    const user = userEvent.setup();
    renderConsole('/chat');
    await screen.findByRole('heading', { name: 'Offen', level: 1 });
    const input = await openPalette(user);
    await user.type(input, 'm');
    expect(await a11yViolations()).toEqual([]);
  }, 20_000);
});
