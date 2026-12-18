import { describe, expect, test } from 'bun:test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderConsole, withFeatures } from '../../test/render';

const overview = () => screen.findByRole('dialog', { name: 'Tastenkürzel' });
const groups = (dialog: HTMLElement) => within(dialog).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
const rows = (dialog: HTMLElement) => [...dialog.querySelectorAll('dt')].map((dt) => dt.textContent);

describe('The shortcut overview', () => {
  test('? shows what works here; Escape closes it and gives focus back', async () => {
    const user = userEvent.setup();
    renderConsole('/projekte/shop');
    await screen.findByRole('heading', { name: 'Shop', level: 1 });
    const back = screen.getByRole('link', { name: 'Zurück zu Projekte' });
    back.focus();
    await user.keyboard('?');
    const dialog = await overview();
    expect(groups(dialog)).toEqual(['Überall', 'Im Projekt']);
    expect(rows(dialog)).toEqual([
      'Gehe zu: Projekt, Kanal oder Tab',
      'Offen',
      'Projekte',
      'Letzter Kanal',
      'Diese Übersicht',
      'Schließt die Palette, den Thread oder diese Übersicht',
      'Voriger Tab',
      'Nächster Tab',
    ]);
    // Each row's keys are read as words, the caps are for the eye.
    expect(within(dialog).getByText('g dann p')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tastenkürzel' })).toBeNull());
    expect(document.activeElement).toBe(back);
  });

  test('lists only rows whose feature the session has', async () => {
    const user = userEvent.setup();
    renderConsole('/chat', { overrides: withFeatures(['chat']) });
    await screen.findByRole('heading', { name: 'Chat', level: 1 });
    await user.keyboard('?');
    const dialog = await overview();
    expect(groups(dialog)).toEqual(['Überall']);
    expect(rows(dialog)).not.toContain('Offen');
    expect(rows(dialog)).not.toContain('Projekte');
    expect(rows(dialog)).toContain('Letzter Kanal');
  });

  test('opens from the account menu too', async () => {
    const user = userEvent.setup();
    renderConsole('/chat');
    await user.click(await screen.findByRole('button', { name: 'Konto: Mara Lindqvist, Kürzel ML' }));
    await user.click(await screen.findByRole('menuitem', { name: /Alle Tastenkürzel/ }));
    expect(await overview()).toBeTruthy();
  });
});

describe('Single keys', () => {
  test('do nothing while a text field has focus', async () => {
    const user = userEvent.setup();
    renderConsole('/chat/mara-b2b');
    const composer = await screen.findByRole('textbox', { name: /Nachricht an/ });
    await user.click(composer);
    await user.keyboard('gp?');
    expect(window.location.pathname).toBe('/chat/mara-b2b');
    expect(screen.queryByRole('dialog', { name: 'Tastenkürzel' })).toBeNull();
    expect((composer as HTMLTextAreaElement).value).toBe('gp?');
  });

  test('switch off in the account menu, remembered; ⌘K still works', async () => {
    const user = userEvent.setup();
    const view = renderConsole('/chat');
    await user.click(await screen.findByRole('button', { name: 'Konto: Mara Lindqvist, Kürzel ML' }));
    const toggle = await screen.findByRole('menuitemcheckbox', { name: 'Einzeltasten-Kürzel' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await user.click(toggle);
    expect(window.localStorage.getItem('loopfactory.shortcuts')).toBe('off');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await user.keyboard('gp');
    expect(window.location.pathname).toBe('/chat');
    await user.keyboard('{Meta>}k{/Meta}');
    expect(await screen.findByRole('combobox', { name: 'Gehe zu' })).toBeTruthy();
    view.unmount();

    // A new page keeps the choice.
    renderConsole('/chat');
    await screen.findByRole('heading', { name: 'Offen', level: 1 });
    await user.keyboard('gp');
    expect(window.location.pathname).toBe('/chat');
  });
});
