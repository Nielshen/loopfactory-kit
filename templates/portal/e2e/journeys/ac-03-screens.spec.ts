import { expect, signIn, test, width } from '../fixtures.ts';
import { everyScreen } from './screens.ts';

/**
 * AC-3: `verify` is green in the kit's CI, both themes, both widths, no axe
 * finding, no CSP report. Here the browser's part: every screen, its
 * accessibility tree as committed, and its code loaded only when needed.
 */
test('AC-3: every screen has no axe finding and no CSP report, and its ARIA tree as committed', async ({ page, guard }, testInfo) => {
  await signIn(page);
  await everyScreen(page, guard, width(testInfo));
});

test('AC-3: a screen’s code loads with the screen, not with the start', async ({ page }) => {
  const scripts: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scripts.push(new URL(request.url()).pathname);
  });
  const lazy = (name: string) => scripts.some((path) => new RegExp(`^/assets/${name}-[\\w-]+\\.js$`).test(path));
  await signIn(page);
  for (const name of ['monitoring', 'palette', 'shortcut-help', 'files', 'uppy']) expect(lazy(name), `${name} with the start`).toBe(false);

  await page.goto('/projekte/shop');
  await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeVisible();
  expect(lazy('monitoring'), 'monitoring with the project').toBe(false);
  await page.getByRole('navigation', { name: 'Projekt' }).getByRole('link', { name: 'Monitoring' }).click();
  await expect(page.getByRole('list', { name: 'Kennzahlen' })).toBeVisible();
  expect(lazy('monitoring'), 'monitoring with its tab').toBe(true);
});
