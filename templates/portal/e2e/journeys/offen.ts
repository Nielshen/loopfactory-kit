import type { Locator, Page } from '@playwright/test';
import { expect } from '../fixtures.ts';

/**
 * Offen of the `default` scenario's owner: two firing alerts and a task,
 * each with why it is open. Every journey that settles an item takes it
 * back, so the next one finds the same list.
 */
export const MINE = ['Fehlerquote erhöht', 'Checkout langsam', 'API-Schlüssel des Zahlungsanbieters erneuern'] as const;

/** The list "Bei mir". */
export const mine = (page: Page): Locator => page.getByRole('list', { name: /^Bei mir/ });

/** The row of an item in "Bei mir". */
export const row = (page: Page, title: string): Locator => mine(page).getByRole('listitem').filter({ has: page.getByText(title, { exact: true }) });

/** The titles in "Bei mir", in order. */
export const titles = (page: Page): Promise<string[]> => mine(page).getByRole('listitem').locator('strong').allTextContents();

/** The status line of Offen: what was done. */
export const status = (page: Page): Locator => page.getByRole('region', { name: 'Offen' }).getByRole('status').first();

/** Rückgängig, beside the status line while there is something to take back. */
export const undo = (page: Page): Locator => page.getByRole('region', { name: 'Offen' }).getByRole('button', { name: 'Rückgängig' });

/** The row that holds the focus: its title. */
export const focusedTitle = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.activeElement?.closest('[data-row]')?.querySelector('strong, .truncate')?.textContent ?? null);

/** Waits until "Bei mir" shows `expected`, in order. */
export async function expectTitles(page: Page, expected: readonly string[]): Promise<void> {
  await expect.poll(() => titles(page)).toEqual([...expected]);
}
