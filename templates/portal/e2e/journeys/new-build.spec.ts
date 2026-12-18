import { expect, signIn, test, width } from '../fixtures.ts';

/**
 * Plan 6.3: a deploy of a new build while a tab is open. The component's
 * answers start to carry another `Lf-Build`; the tab offers "Neue Version ·
 * Neu laden" and reloads only when asked, so a draft is not lost; the
 * reload runs the new build.
 */
test('Journey: a new build while a tab is open offers the reload and keeps the draft until asked', async ({ page, guard }, testInfo) => {
  await signIn(page, { to: '/chat/plattform' });
  const draft = page.getByRole('textbox', { name: 'Nachricht an #plattform' });
  await draft.fill('Ein Entwurf, der bleibt');

  // The deploy: from now on every answer of /api comes from the next build.
  let next: string | undefined;
  await page.route('**/api/v1/**', async (route) => {
    // Played by Playwright, not the page: the browser's Fetch Metadata is sent on.
    const response = await route.fetch({ headers: { ...(await route.request().allHeaders()), 'sec-fetch-site': 'same-origin' } });
    next ??= `${response.headers()['lf-build'] ?? 'build'}-next`;
    await route.fulfill({ response, headers: { ...response.headers(), 'lf-build': next } });
  });
  // The next poll brings it.
  const line = page.locator('[data-state="new-build"]');
  await expect(line).toContainText('Neue Version', { timeout: 10_000 });
  await expect(draft).toHaveValue('Ein Entwurf, der bleibt');
  await guard.axe('the new-build line');

  await page.unroute('**/api/v1/**');
  const reload = line.getByRole('button', { name: 'Neu laden' });
  await Promise.all([page.waitForEvent('load'), width(testInfo) === 'phone' ? reload.tap() : reload.click()]);
  await expect(page.getByRole('heading', { level: 1, name: '# plattform' })).toBeVisible();
  await expect(page.locator('[data-state="new-build"]')).toHaveCount(0);
});
