import { describe, expect, test } from 'bun:test';
import { render, screen, waitFor } from '@testing-library/react';
import { renderConsole, withFeatures } from '../../test/render';
import { BrandMark } from './nav';

describe('Navigation', () => {
  test('has Chat · Projekte, no Home, and marks the current one', async () => {
    renderConsole('/projekte');
    const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
    const links = ['Chat', 'Projekte'].map((name) => screen.getByRole('link', { name: new RegExp(`^${name}`) }));
    expect(links.every((link) => nav.contains(link))).toBe(true);
    expect(screen.queryByRole('link', { name: /^Home/ })).toBeNull();
    expect(screen.getByRole('link', { name: /^Projekte/ }).getAttribute('aria-current')).toBe('page');
  });

  test('the console starts in Chat, and Chat carries what waits on me', async () => {
    renderConsole('/');
    await waitFor(() => expect(window.location.pathname).toBe('/chat'));
    expect(await screen.findByRole('heading', { name: 'Offen', level: 1 })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('link', { name: /^Chat/ }).textContent).toBe('Chat5'));
  });

  test('without chat it starts in the first entry the session has', async () => {
    renderConsole('/', { overrides: withFeatures(['projects']) });
    await waitFor(() => expect(window.location.pathname).toBe('/projekte'));
    expect(await screen.findByRole('heading', { name: 'Projekte', level: 1 })).toBeTruthy();
  });

  test('a switched-on Verwaltung page opens by deep link and marks the gear', async () => {
    renderConsole('/verwaltung/team', { overrides: withFeatures(['chat', 'team']) });
    expect(await screen.findByRole('heading', { name: 'Team & Zugriff', level: 1 })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Verwaltung' }).className).toContain('bg-accent');
  });

  test('a mark is an icon on a tile, or the logo in a file, and never read out', () => {
    const icon = render(<BrandMark mark="logo" />).container;
    expect(icon.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(icon.querySelector('img')).toBeNull();
    const logo = render(<BrandMark mark={{ file: '/logo.svg' }} />).container;
    expect(logo.querySelector('img')?.getAttribute('src')).toBe('/logo.svg');
    expect(logo.querySelector('img')?.getAttribute('alt')).toBe('');
    expect(logo.querySelector('svg')).toBeNull();
  });
});
