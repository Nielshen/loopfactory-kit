import { describe, expect, test } from 'bun:test';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { a11yViolations, renderConsole } from '../../test/render';

describe('Apps', () => {
  test('lists every app with sandboxes, dev and prod, and jump links', async () => {
    renderConsole('#/apps');
    const shop = (await screen.findByRole('heading', { name: 'shop' })).closest('article') as HTMLElement;
    expect(screen.getAllByRole('article')).toHaveLength(5);
    expect(within(shop).getByText('7c2e9aa')).toBeTruthy();
    expect(within(shop).getByText('3 hinter dev')).toBeTruthy();
    expect(within(shop).getByRole('link', { name: /Website/ }).getAttribute('href')).toBe('https://shop.nordwerk.test');
    const lager = screen.getByRole('heading', { name: 'lager' }).closest('article') as HTMLElement;
    expect(within(lager).getByText('Störung')).toBeTruthy();
    expect(within(lager).getByRole('img', { name: '47 doppelte Buchungen' })).toBeTruthy();
  });

  test('has no axe violations', async () => {
    renderConsole('#/apps');
    await screen.findAllByRole('article');
    expect(await a11yViolations()).toEqual([]);
  });
});

describe('App overview', () => {
  test('shows the environment tiles Sandboxen → dev → prod', async () => {
    renderConsole('#/apps/shop');
    const sandbox = await screen.findByRole('article', { name: 'Sandbox: Rückgabefrist 30 Tage' });
    expect(within(sandbox).getByText(/a3f9c21/)).toBeTruthy();
    expect(within(sandbox).getByText('vor 12 min')).toBeTruthy();
    expect(within(sandbox).getByText(/endet in 5 h/)).toBeTruthy();
    expect(within(sandbox).getByText('Agent')).toBeTruthy();

    const local = screen.getByRole('article', { name: 'Sandbox: Versand nach PLZ staffeln' });
    expect(within(local).getByText('nicht committet')).toBeTruthy();
    expect(within(local).getByText('Mensch')).toBeTruthy();
    expect(within(local).getByText(/endet in 45 min/)).toBeTruthy();

    expect(within(screen.getByRole('article', { name: /^dev:/ })).getByText('auf Stand')).toBeTruthy();
    const prod = screen.getByRole('article', { name: 'prod: v2.14 · Gutschein im Warenkorb' });
    expect(within(prod).getByText('3 Commits hinter dev')).toBeTruthy();
    expect(within(prod).getByRole('button', { name: 'Ausrollen' })).toBeTruthy();
  });

  test('the version picker switches the Fassung and back to main', async () => {
    const user = userEvent.setup();
    renderConsole('#/apps/shop');
    await user.click(await screen.findByRole('button', { name: /Fassung:\s*main/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: /feat\/rueckgabe-30-tage/ }));
    expect(window.location.hash).toBe('#/apps/shop?fassung=feat%2Frueckgabe-30-tage');
    const banner = await screen.findByRole('status');
    expect(banner.textContent).toContain('4 Commits vor main');
    // Docs follow the version.
    expect(screen.getByRole('link', { name: 'Docs' }).getAttribute('href')).toBe('#/apps/shop/docs?fassung=feat%2Frueckgabe-30-tage');
    await user.click(within(banner).getByRole('link', { name: 'Zu main' }));
    expect(await screen.findByRole('button', { name: /Fassung:\s*main/ })).toBeTruthy();
  });

  test('the other tabs are stubs that follow the version', async () => {
    renderConsole('#/apps/shop/docs?fassung=docs%2Fadr-0012');
    expect(await screen.findByRole('heading', { name: 'Docs' })).toBeTruthy();
    expect(screen.getByText('docs/adr-0012', { selector: 'code' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Docs' }).getAttribute('aria-current')).toBe('page');
  });

  test('has no axe violations', async () => {
    renderConsole('#/apps/shop');
    await screen.findAllByRole('article');
    expect(await a11yViolations()).toEqual([]);
  });
});
