import type { Page } from '@playwright/test';
import { BEFORE_SIGN_IN, expect, test } from '../fixtures.ts';
import { expectTitles, focusedTitle, MINE } from './offen.ts';

/**
 * Plan 6.3: keyboard-only triage. From the signed-out console through the
 * login page to Offen and on to Projekte, with not one pointer event: every
 * page reports each pointer, mouse, touch or wheel event it gets.
 */

declare global {
  interface Window {
    lfPointer?: (type: string) => Promise<void>;
  }
}

/** Tabs forward until the focus is on an element whose accessible text matches `name`; at most `max` presses. */
async function tabTo(page: Page, name: RegExp, max = 25): Promise<void> {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    const text = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return `${el?.getAttribute('aria-label') ?? ''} ${el?.textContent ?? ''}`.trim();
    });
    if (name.test(text)) return;
  }
  throw new Error(`no element matching ${name} within ${max} Tab presses`);
}

test('Journey: keyboard-only triage, from the sign-in to Offen and Projekte, without one pointer event', async ({ page, context, guard }) => {
  const pointer: string[] = [];
  await context.exposeBinding('lfPointer', (source, type: string) => void pointer.push(`${type} on ${source.page.url()}`));
  await context.addInitScript(() => {
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'wheel', 'contextmenu']) {
      window.addEventListener(type, () => void window.lfPointer?.(type), { capture: true });
    }
  });
  guard.allow('console', BEFORE_SIGN_IN.pattern, BEFORE_SIGN_IN.why);
  const login = process.env['LOGIN_ORIGIN'] ?? '';

  await page.goto('/chat/offen');
  await expect(page.getByRole('heading', { level: 1, name: 'Nicht angemeldet' })).toBeVisible();
  await tabTo(page, /^Anmelden/);
  await page.keyboard.press('Enter');
  await page.waitForURL((url) => url.origin === login);
  await tabTo(page, /Mara Lindqvist/);
  await page.keyboard.press('Enter');
  await page.waitForURL((url) => url.origin !== login);
  await expect(page).toHaveURL(/\/chat\/offen$/);
  await expectTitles(page, MINE);

  // Through the list, settle, take back.
  await page.keyboard.press('j');
  await expect.poll(() => focusedTitle(page)).toBe('Fehlerquote erhöht');
  await page.keyboard.press('j');
  await expect.poll(() => focusedTitle(page)).toBe('Checkout langsam');
  await page.keyboard.press('e');
  await expectTitles(page, ['Fehlerquote erhöht', 'API-Schlüssel des Zahlungsanbieters erneuern']);
  await expect.poll(() => focusedTitle(page)).toBe('API-Schlüssel des Zahlungsanbieters erneuern');
  await page.keyboard.press('k');
  await page.keyboard.press('i');
  await expectTitles(page, ['API-Schlüssel des Zahlungsanbieters erneuern']);
  await page.keyboard.press('z');
  await page.keyboard.press('z');
  await expectTitles(page, MINE);
  await guard.axe('Offen after the keyboard');

  // g p goes to Projekte.
  await page.keyboard.press('g');
  await page.keyboard.press('p');
  await expect(page).toHaveURL(/\/projekte$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Projekte' })).toBeVisible();

  expect(pointer, 'no pointer event in the whole journey').toEqual([]);
});
