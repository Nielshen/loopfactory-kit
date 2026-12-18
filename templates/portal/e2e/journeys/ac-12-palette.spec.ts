import type { Page } from '@playwright/test';
import { expect, signIn, test, width } from '../fixtures.ts';

/** AC-12: ⌘K takes me to any project, channel or tab; `?` shows the shortcuts. */

/** Opens the palette, types `query` and takes the option `option` with Enter. */
async function go(page: Page, query: string, option: RegExp): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByRole('combobox', { name: 'Gehe zu' });
  await expect(input).toBeFocused();
  await input.fill(query);
  const listbox = page.getByRole('listbox', { name: 'Ziele' });
  await expect(listbox.getByRole('option').first()).toHaveAccessibleName(option);
  await page.keyboard.press('Enter');
  await expect(input).toHaveCount(0);
}

test('AC-12: ⌘K takes me to a project, a channel and a tab; ? shows the shortcuts; both load when asked for', async ({ page, guard }, testInfo) => {
  const scripts: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scripts.push(new URL(request.url()).pathname);
  });
  const loaded = (name: string) => scripts.some((path) => path.startsWith(`/assets/${name}-`));

  await signIn(page);
  expect(loaded('palette'), 'the palette before ⌘K').toBe(false);

  await go(page, 'lager', /^Lager/);
  await expect(page).toHaveURL(/\/projekte\/lager$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Lager' })).toBeVisible();
  expect(loaded('palette'), 'the palette after ⌘K').toBe(true);

  await go(page, 'plattform', /^# plattform/);
  await expect(page).toHaveURL(/\/chat\/plattform$/);
  await expect(page.getByRole('heading', { level: 1, name: '# plattform' })).toBeVisible();

  await go(page, 'shop mon', /^Shop › Monitoring/);
  await expect(page).toHaveURL(/\/projekte\/shop\/monitoring$/);
  await expect(page.getByRole('list', { name: 'Kennzahlen' })).toBeVisible();

  // Open, as axe sees it.
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog', { name: 'Gehe zu' })).toBeVisible();
  await guard.axe('the palette');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Gehe zu' })).toHaveCount(0);

  expect(loaded('shortcut-help'), 'the shortcuts before ?').toBe(false);
  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: 'Tastenkürzel' });
  await expect(help).toBeVisible();
  await expect(help).toContainText('Gehe zu: Projekt, Kanal oder Tab');
  await guard.axe('the shortcuts');
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);

  // On a phone, the button opens the palette too.
  if (width(testInfo) === 'phone') {
    await page.getByRole('button', { name: /^Gehe zu/ }).tap();
    await expect(page.getByRole('combobox', { name: 'Gehe zu' })).toBeFocused();
    await page.getByRole('combobox', { name: 'Gehe zu' }).fill('b2b');
    await page.getByRole('option', { name: /^B2B-Portal/ }).first().tap();
    await expect(page).toHaveURL(/\/projekte\/b2b$/);
  }
});
