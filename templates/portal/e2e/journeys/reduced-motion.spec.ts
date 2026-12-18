import type { Page } from '@playwright/test';
import { expect, signIn, test } from '../fixtures.ts';

/**
 * Plan 6.3: reduced motion. While Projekte loads slowly (`delivery:slow`,
 * 2 s) its skeleton pulses; with `prefers-reduced-motion: reduce` nothing
 * on the page runs an animation. The same load without the preference
 * shows that the check sees the pulse.
 */
async function animationsWhileLoading(page: Page): Promise<number> {
  await page.reload();
  // The skeleton shows after a short wait, with its announcement.
  await expect(page.locator('[aria-busy="true"] > [role="status"]').first()).not.toBeEmpty();
  return page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
}

test('Journey: with reduced motion nothing moves, also while a screen loads', async ({ page, guard }) => {
  await signIn(page, { to: '/projekte', fault: 'delivery:slow' });

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await animationsWhileLoading(page), 'the skeleton pulses without the preference').toBeGreaterThan(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await animationsWhileLoading(page), 'nothing runs with reduced motion').toBe(0);
  await expect(page.getByRole('heading', { level: 2, name: /^Apps/ })).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0);
  await guard.axe('Projekte with reduced motion');
});
