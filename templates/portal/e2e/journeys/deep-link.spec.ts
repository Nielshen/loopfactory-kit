import { BEFORE_SIGN_IN, expect, test } from '../fixtures.ts';

/**
 * Plan 6.3: return from the login to a deep link. A link to an alert on a
 * project's Monitoring tab, opened signed out, comes back after the
 * sign-in with its query and its anchor, and shows the alert.
 */
test('Journey: the sign-in returns to a deep link with its query and anchor', async ({ page, guard }) => {
  guard.allow('console', BEFORE_SIGN_IN.pattern, BEFORE_SIGN_IN.why);
  const login = process.env['LOGIN_ORIGIN'] ?? '';
  const link = '/projekte/shop/monitoring?env=prod#alert-fx-a-1';

  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1, name: 'Nicht angemeldet' })).toBeVisible();
  await page.getByRole('link', { name: /^Anmelden/ }).click();
  await page.waitForURL((url) => url.origin === login);
  await page.getByRole('group', { name: 'Anmelden als' }).getByRole('button').first().click();
  await page.waitForURL((url) => url.origin !== login);

  const landed = new URL(page.url());
  expect(landed.pathname + landed.search + landed.hash).toBe(link);
  await expect(page.getByRole('group', { name: 'Umgebung' }).getByRole('button', { name: 'prod' })).toHaveAttribute('aria-pressed', 'true');
  const alert = page.locator('#alert-fx-a-1');
  await expect(alert).toContainText('Checkout langsam');
  await expect(alert).toBeInViewport();
  await guard.axe('the alert after the sign-in');
});
