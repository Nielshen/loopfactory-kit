import { expect, settled, signIn, test } from '../fixtures.ts';
import { SCREENS } from './screens.ts';

/**
 * Plan 6.3: 200 % zoom. At 200 % a browser lays out half as many CSS
 * pixels; WCAG 1.4.10 asks for reflow down to 320. Every screen at that
 * width: no sideways scrolling, the heading in view, no axe finding.
 */
test('Journey: at 200 % zoom every screen reflows without sideways scrolling', async ({ page, guard }) => {
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  await signIn(page);
  await page.setViewportSize({ width: Math.max(320, Math.round(size.width / 2)), height: Math.round(size.height / 2) });
  for (const screen of SCREENS) {
    await page.goto(screen.path);
    await expect(page.getByRole('heading', { level: 1, name: screen.heading })).toBeVisible();
    await settled(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${screen.name} scrolls sideways by ${overflow} px`).toBeLessThanOrEqual(0);
    await guard.axe(`${screen.name} at 200 %`);
  }
});
