import { expect, type Page } from '@playwright/test';
import type { Guard } from '../fixtures.ts';

/**
 * The first journey: the greeting from `wasi:config`, a note written to the
 * key-value bucket and read back, and a request to the app `greeter`.
 * Shared with the planted tests, which run it with a fault in the page.
 */
export async function firstJourney(page: Page, guard: Guard, noteId: string): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hello from wash dev, world');
  await guard.axe('loaded');

  await page.getByLabel('Id').fill(noteId);
  await page.getByLabel('Text').fill('Written in the browser');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  await page.getByLabel('Text').fill('');
  await page.getByRole('button', { name: 'Load' }).click();
  await expect(page.getByText('Loaded.')).toBeVisible();
  await expect(page.getByLabel('Text')).toHaveValue('Written in the browser');

  await page.getByLabel('Name').fill('Ada');
  await page.getByRole('button', { name: 'Greet' }).click();
  await expect(page.getByText('{"greeting":"Hi Ada"}')).toBeVisible();
  await guard.axe('after the greeting');
}
