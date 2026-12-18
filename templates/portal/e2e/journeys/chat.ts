import type { Locator, Page } from '@playwright/test';
import { expect, signIn, unique } from '../fixtures.ts';
import type { Guard } from '../guard.ts';

/** The composer of a channel, or of a thread reply. */
export const composer = (page: Page, channel: string): Locator => page.getByRole('textbox', { name: `Nachricht an #${channel}` });

/** The message log of a channel. */
export const log = (page: Page, channel: string): Locator => page.getByRole('log', { name: `Verlauf von #${channel}` });

/** The messages in a channel's log that say `text`. */
export const said = (page: Page, channel: string, text: string): Locator =>
  log(page, channel).getByRole('listitem').filter({ has: page.getByText(text, { exact: true }) });

/**
 * Sends `text` from the channel's composer and waits until the component
 * has it: the row leaves "wird gesendet".
 */
export async function send(page: Page, channel: string, text: string): Promise<void> {
  await composer(page, channel).fill(text);
  await composer(page, channel).press('Enter');
  await expect(said(page, channel, text)).toHaveCount(1);
  await expect(said(page, channel, text)).not.toContainText('wird gesendet');
}

/**
 * AC-11's first part, shared with the planted tests: in #shop a message,
 * then a reply in its thread from the keyboard, checked by axe.
 */
export async function threadInProjectChannel(page: Page, guard: Guard): Promise<void> {
  await signIn(page, { to: '/chat/c-shop' });
  await expect(page.getByRole('heading', { level: 1, name: '# shop' })).toBeVisible();
  await guard.axe('#shop');
  const first = unique('Im Projektkanal');
  await send(page, 'shop', first);
  // Out of the field, k focuses the newest message, r answers it in its thread.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('k');
  await page.keyboard.press('r');
  const reply = page.getByRole('textbox', { name: /^Antwort an Mara Lindqvist/ });
  await expect(reply).toBeFocused();
  const answer = unique('Im Thread');
  await reply.fill(answer);
  await reply.press('Enter');
  await expect(said(page, 'shop', answer)).toContainText('↪ Antwort an Mara Lindqvist');
  await expect(said(page, 'shop', first)).toContainText('1 Antwort');
  await guard.axe('#shop with a thread');
}
