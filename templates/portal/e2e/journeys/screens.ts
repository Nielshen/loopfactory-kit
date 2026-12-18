import type { Page } from '@playwright/test';
import { expect, settled } from '../fixtures.ts';
import type { Guard } from '../guard.ts';
import type { Width } from '../harness.ts';

/**
 * The screens of M1 and M2 as the `default` scenario shows them, each with
 * the heading it opens on. #lager is the channel no journey writes to, so
 * its ARIA tree holds still.
 */
export const SCREENS = [
  { name: 'start', path: '/', heading: 'Offen' },
  { name: 'offen', path: '/chat/offen', heading: 'Offen' },
  { name: 'channel', path: '/chat/c-lager', heading: '# lager' },
  { name: 'projects', path: '/projekte', heading: 'Projekte' },
  { name: 'project', path: '/projekte/shop', heading: 'Shop' },
  { name: 'monitoring', path: '/projekte/shop/monitoring?env=prod', heading: 'Shop' },
] as const;

/**
 * AC-3's journey: each screen loaded, settled, checked by axe and held to
 * its committed ARIA snapshot `aria/<screen>-<width>.aria.yml`. Shared with
 * the planted tests. Expects a signed-in page.
 */
export async function everyScreen(page: Page, guard: Guard, width: Width, aria = true): Promise<void> {
  for (const screen of SCREENS) {
    await page.goto(screen.path);
    await expect(page.getByRole('heading', { level: 1, name: screen.heading })).toBeVisible();
    await settled(page);
    await guard.axe(screen.name);
    if (aria) await expect(page.locator('body')).toMatchAriaSnapshot({ name: `${screen.name}-${width}.aria.yml` });
  }
}
