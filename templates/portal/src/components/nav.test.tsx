import { describe, expect, test } from 'bun:test';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderConsole } from '../../test/render';

describe('Navigation', () => {
  test('has Home · Chat · Apps and marks the current one', async () => {
    renderConsole('#/apps');
    const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
    const links = ['Home', 'Chat', 'Apps'].map((name) => screen.getByRole('link', { name: new RegExp(`^${name}`) }));
    expect(links.every((link) => nav.contains(link))).toBe(true);
    expect(screen.getByRole('link', { name: /^Apps/ }).getAttribute('aria-current')).toBe('page');
  });

  test('the gear opens Verwaltung', async () => {
    const user = userEvent.setup();
    renderConsole('#/');
    await user.click(await screen.findByRole('button', { name: 'Verwaltung' }));
    for (const name of [/Kosten/, /Secrets/, /Team & Zugriff/, /Plattform/]) {
      expect(await screen.findByRole('menuitem', { name })).toBeTruthy();
    }
  });

  test('asking the agent opens Chat with the question', async () => {
    const user = userEvent.setup();
    renderConsole('#/');
    await user.type(await screen.findByRole('textbox', { name: 'Frag den Agenten' }), 'Was kostet lager?{Enter}');
    expect(await screen.findByText(/Was kostet lager\?/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Chat' })).toBeTruthy();
  });

  test('Chat and the Verwaltung pages are stubs for now', async () => {
    renderConsole('#/verwaltung/team');
    expect(await screen.findByRole('heading', { name: 'Team & Zugriff' })).toBeTruthy();
  });
});
