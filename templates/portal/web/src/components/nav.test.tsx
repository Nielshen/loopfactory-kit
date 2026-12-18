import { describe, expect, test } from 'bun:test';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderConsole } from '../../test/render';

describe('Navigation', () => {
  test('has Chat · Projekte, no Home, and marks the current one', async () => {
    renderConsole('#/projekte');
    const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
    const links = ['Chat', 'Projekte'].map((name) => screen.getByRole('link', { name: new RegExp(`^${name}`) }));
    expect(links.every((link) => nav.contains(link))).toBe(true);
    expect(screen.queryByRole('link', { name: /^Home/ })).toBeNull();
    expect(screen.getByRole('link', { name: /^Projekte/ }).getAttribute('aria-current')).toBe('page');
  });

  test('the console starts in Chat', async () => {
    renderConsole('#/');
    await waitFor(() => expect(window.location.hash).toBe('#/chat'));
    expect(await screen.findByRole('heading', { name: 'Offen', level: 1 })).toBeTruthy();
  });

  test('the gear opens Verwaltung with Kosten, Secrets, Team & Zugriff and the switched-on KI-Modelle', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    await user.click(await screen.findByRole('button', { name: 'Verwaltung' }));
    for (const name of [/Kosten/, /Secrets/, /Team & Zugriff/, /KI-Modelle/]) {
      expect(await screen.findByRole('menuitem', { name })).toBeTruthy();
    }
    expect(screen.queryByRole('menuitem', { name: /Plattform/ })).toBeNull();
  });

  test('asking the agent opens its direct chat with the question', async () => {
    const user = userEvent.setup();
    renderConsole('#/chat');
    await user.type(await screen.findByRole('textbox', { name: 'Suchen oder Agent fragen' }), 'Was kostet lager?{Enter}');
    expect(await screen.findByRole('heading', { name: 'dev-agent', level: 1 })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Nachricht an dev-agent' }) as HTMLInputElement).value).toBe('Was kostet lager?');
  });

  test('the Verwaltung pages open by deep link', async () => {
    renderConsole('#/verwaltung/team');
    expect(await screen.findByRole('heading', { name: 'Team & Zugriff', level: 1 })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Verwaltung' }).className).toContain('bg-accent');
  });
});
