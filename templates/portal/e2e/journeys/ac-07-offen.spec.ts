import type { Locator } from '@playwright/test';
import { expect, signIn, test, width } from '../fixtures.ts';
import { expectTitles, focusedTitle, MINE, row, status, undo } from './offen.ts';

/**
 * AC-7: opening the console shows Offen: what is with me and why. ✓ and
 * Ignorieren work with Rückgängig, from the keyboard alone and on a phone.
 * Here against the fake's alerts and secret-register task; the real ones
 * are M2's.
 */
test('AC-7: Offen shows what is with me and why; ✓ and Ignorieren work with Rückgängig, by pointer, touch and keyboard', async ({ page, guard }, testInfo) => {
  const phone = width(testInfo) === 'phone';
  // A tap on a phone, a click on a laptop.
  const press = (target: Locator) => (phone ? target.tap() : target.click());

  await signIn(page);
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Offen' })).toBeVisible();
  await expectTitles(page, MINE);
  // Each item says why it is open.
  await expect(row(page, 'Checkout langsam')).toContainText(/feuert seit \d\d:\d\d · prod/);
  await expect(row(page, 'API-Schlüssel des Zahlungsanbieters erneuern')).toContainText(/fällig \d+\.\d+\./);
  await guard.axe('Offen');

  await press(row(page, 'Checkout langsam').getByRole('button', { name: /^✓/ }));
  await expectTitles(page, ['Fehlerquote erhöht', 'API-Schlüssel des Zahlungsanbieters erneuern']);
  await expect(status(page)).toContainText('Erledigt: Checkout langsam');
  await guard.axe('after ✓');
  await press(undo(page));
  await expectTitles(page, MINE);
  await expect(status(page)).toContainText('Rückgängig: Checkout langsam');

  await press(row(page, 'Fehlerquote erhöht').getByRole('button', { name: 'Ignorieren' }));
  await expectTitles(page, ['Checkout langsam', 'API-Schlüssel des Zahlungsanbieters erneuern']);
  await expect(status(page)).toContainText('Ignoriert: Fehlerquote erhöht');
  await press(undo(page));
  await expectTitles(page, MINE);

  // Settled on the component, not only on the screen: a reload shows the same.
  await page.reload();
  await expectTitles(page, MINE);

  // The same from the keyboard: j to the first row, e for ✓, z back; i to ignore.
  await page.keyboard.press('j');
  await expect.poll(() => focusedTitle(page)).toBe('Fehlerquote erhöht');
  await page.keyboard.press('e');
  await expectTitles(page, ['Checkout langsam', 'API-Schlüssel des Zahlungsanbieters erneuern']);
  await expect(status(page)).toContainText('Erledigt: Fehlerquote erhöht');
  await page.keyboard.press('z');
  await expectTitles(page, MINE);
  await expect.poll(() => focusedTitle(page)).toBe('Fehlerquote erhöht');
  await page.keyboard.press('j');
  await page.keyboard.press('i');
  await expectTitles(page, ['Fehlerquote erhöht', 'API-Schlüssel des Zahlungsanbieters erneuern']);
  await page.keyboard.press('z');
  await expectTitles(page, MINE);
});
