import { describe, expect, test } from 'bun:test';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { a11yViolations, renderConsole } from '../../test/render';

describe('Projekte', () => {
  test('lists every project with sandboxes, dev and prod, and jump links', async () => {
    renderConsole('#/projekte');
    const mara = (await screen.findByRole('heading', { name: 'Mara B2B' })).closest('article') as HTMLElement;
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(within(mara).getByText('7c2e9aa')).toBeTruthy();
    expect(within(mara).getByText('3 hinter dev')).toBeTruthy();
    expect(within(mara).getByRole('link', { name: /Portal/ }).getAttribute('href')).toBe('https://b2b.nordwerk.test');
    const shop = screen.getByRole('heading', { name: 'Shop' }).closest('article') as HTMLElement;
    expect(within(shop).getByText('Störung')).toBeTruthy();
  });

  test('has no axe violations', async () => {
    renderConsole('#/projekte');
    await screen.findAllByRole('article');
    expect(await a11yViolations()).toEqual([]);
  });
});

describe('Project overview', () => {
  test('the version picker switches the Fassung and back to main', async () => {
    const user = userEvent.setup();
    renderConsole('#/projekte/mara-b2b');
    await user.click(await screen.findByRole('button', { name: /Fassung:\s*main/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: /feat\/sammelrechnung/ }));
    expect(window.location.hash).toBe('#/projekte/mara-b2b?fassung=feat%2Fsammelrechnung');
    const banner = await screen.findByRole('status');
    expect(banner.textContent).toContain('6 Commits vor main');
    expect(screen.getByRole('link', { name: 'Docs' }).getAttribute('href')).toBe('#/projekte/mara-b2b/docs?fassung=feat%2Fsammelrechnung');
    await user.click(within(banner).getByRole('link', { name: 'Zu main' }));
    expect(await screen.findByRole('button', { name: /Fassung:\s*main/ })).toBeTruthy();
  });

  test('has no axe violations', async () => {
    renderConsole('#/projekte/mara-b2b');
    await screen.findAllByRole('article');
    expect(await a11yViolations()).toEqual([]);
  });
});
