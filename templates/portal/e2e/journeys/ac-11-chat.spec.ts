import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { expect, newTab, signIn, test, unique, width } from '../fixtures.ts';
import { composer, log, said, send, threadInProjectChannel } from './chat.ts';

/**
 * AC-11: in a project channel and #plattform I send messages and thread
 * replies; deploy and alert cards appear; another tab shows a new message
 * within 5 s; a retry never posts twice.
 */
test('AC-11: messages and thread replies in a project channel and #plattform; another tab sees one within 5 s; a retry never posts twice', async ({ page, context, guard }, testInfo) => {
  const press = (target: Locator) => (width(testInfo) === 'phone' ? target.tap() : target.click());

  // A project channel: a message, then a reply in its thread.
  await threadInProjectChannel(page, guard);

  // #plattform, with a second tab open on it.
  await page.goto('/chat/plattform');
  await expect(page.getByRole('heading', { level: 1, name: '# plattform' })).toBeVisible();
  const other = await newTab(context);
  await other.goto('/chat/plattform');
  await expect(log(other, 'plattform')).toBeVisible();
  const seen = unique('Für den anderen Tab');
  await send(page, 'plattform', seen);
  const sentAt = Date.now();
  await expect(said(other, 'plattform', seen)).toHaveCount(1, { timeout: 5_000 });
  testInfo.annotations.push({ type: 'second tab', description: `the message showed after ${Date.now() - sentAt} ms` });
  await other.close();

  // A thread reply by touch or mouse: Antworten on the message does what r does.
  await press(said(page, 'plattform', seen).getByRole('button', { name: 'Antworten an Mara Lindqvist im Thread' }));
  const reply = page.getByRole('textbox', { name: /^Antwort an Mara Lindqvist/ });
  await expect(reply).toBeFocused();
  const tapped = unique('Per Tipp');
  await reply.fill(tapped);
  await reply.press('Enter');
  await expect(said(page, 'plattform', tapped)).toContainText('↪ Antwort an Mara Lindqvist');
  await expect(said(page, 'plattform', seen)).toContainText('1 Antwort');

  // A send whose answers are lost: the component stores it, the browser
  // never hears back, on the client's own retries too; and the line is
  // down for the channel's reads, or the reload after the failed send
  // would show the stored message before the retry. The reads come back
  // only once the retry went out: the first read that shows the stored
  // message settles the row by itself and takes the retry button away.
  guard.allow('console', /net::ERR_CONNECTION_RESET at http:\/\/[^/]+\/api\/v1\/chat\/channels\/plattform\/messages(\?.*)?$/, 'the answers this journey cuts off');
  let lose = true;
  let loseReads = true;
  const posted: string[] = [];
  const statuses: number[] = [];
  const messages = '**/api/v1/chat/channels/plattform/messages*';
  await page.route(messages, async (route) => {
    if (route.request().method() !== 'POST') return loseReads ? route.abort('connectionreset') : route.fallback();
    posted.push((await route.request().headerValue('idempotency-key')) ?? '');
    // Played by Playwright, not the page: the browser's Fetch Metadata is
    // sent on, or the CSRF check refuses it.
    const response = await route.fetch({ headers: { ...(await route.request().allHeaders()), 'sec-fetch-site': 'same-origin' } });
    statuses.push(response.status());
    if (lose) return route.abort('connectionreset');
    return route.fulfill({ response });
  });
  const once = unique('Nur einmal');
  await composer(page, 'plattform').fill(once);
  await composer(page, 'plattform').press('Enter');
  await expect(said(page, 'plattform', once)).toContainText('Nicht gesendet');
  lose = false;
  await press(said(page, 'plattform', once).getByRole('button', { name: 'Erneut senden' }));
  loseReads = false;
  await expect(said(page, 'plattform', once)).not.toContainText(/Nicht gesendet|wird gesendet/);
  expect(new Set(posted).size, 'every try carries the one Idempotency-Key').toBe(1);
  // Stored by the first try (201); every later try got that message back (200).
  expect(statuses[0]).toBe(201);
  expect(statuses.slice(1).every((status) => status === 200), JSON.stringify(statuses)).toBe(true);
  expect(statuses.length).toBeGreaterThan(1);
  await page.unroute(messages);
  // What the component kept: the message once.
  await page.reload();
  await expect(said(page, 'plattform', once)).toHaveCount(1);
  await guard.axe('#plattform after the retry');
});

test('AC-11: deploys show as lines and alerts as cards that link to Monitoring (the demo fixture: the component posts no cards yet)', async ({ page, guard }) => {
  // The component stores text only; deploy and alert cards come with the
  // platform's events (M2). Until then their rendering is held to the
  // demo fixture, answered in the browser for #shop.
  const demo = (await Bun.file(join(import.meta.dir, '..', '..', 'fixtures', 'api', 'v1', 'demo', 'chat.messages.json')).json()) as {
    items: { channel: string }[];
  };
  const items = demo.items.filter((m) => m.channel === 'shop').map((m) => ({ ...m, channel: 'c-shop' }));
  await page.route('**/api/v1/chat/channels/c-shop/messages*', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { items } }) : route.fallback(),
  );
  await signIn(page, { to: '/chat/c-shop' });
  const messages = log(page, 'shop');
  await expect(messages.getByText('Versandkosten nach Gewicht')).toBeVisible();
  const alert = messages.getByRole('listitem').filter({ has: page.getByText('Checkout langsam', { exact: true }) });
  await expect(alert.getByRole('link', { name: 'Monitoring ↗' })).toHaveAttribute('href', /^\/projekte\/shop\/monitoring\?env=prod#alert-/);
  await guard.axe('#shop with cards');
  await alert.getByRole('link', { name: 'Monitoring ↗' }).click();
  await expect(page.getByRole('list', { name: 'Kennzahlen' })).toBeVisible();
});
