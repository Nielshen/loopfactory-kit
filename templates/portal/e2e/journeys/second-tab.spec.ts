import { expect, newTab, post, signIn, test, unique, width } from '../fixtures.ts';
import { log, said } from './chat.ts';

/**
 * Plan 6.3: a second tab sees a message within the poll interval. Here a
 * colleague writes in #plattform while the reader is scrolled up in it: the
 * new message comes in below the viewport, nothing moves, and the pill "1
 * neue Nachricht" says so; the pill takes the reader there. (A message of
 * one's own gets no pill: the colleague is Jonas of the `demo` scenario,
 * in the same organisation.)
 */
test('Journey: a second tab sees a colleague’s message within the poll interval; scrolled up, the page holds still and a pill says so', async ({ page, context, browser, baseURL, guard }, testInfo) => {
  await signIn(page, { to: '/chat/plattform' });
  // A channel longer than the screen, in fewer sends than the send rate
  // allows a minute (30).
  const filler = 'Eine lange Zeile, damit der Kanal länger als der Bildschirm wird. '.repeat(8);
  for (let i = 1; i <= 12; i += 1) await post(page, 'plattform', unique(`${i}. ${filler}`));

  const reader = await newTab(context);
  await reader.goto('/chat/plattform');
  await expect(log(reader, 'plattform').getByRole('listitem').nth(11)).toBeAttached();
  expect(await reader.evaluate(() => document.documentElement.scrollHeight > 2 * window.innerHeight), 'the channel is longer than the screen').toBe(true);
  await reader.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => reader.evaluate(() => window.scrollY)).toBe(0);

  // The colleague, in a browser of their own.
  const colleague = await browser.newContext({ ...(baseURL === undefined ? {} : { baseURL }), ignoreHTTPSErrors: true });
  try {
    const theirs = await colleague.newPage();
    await signIn(theirs, { scenario: 'demo', account: /^Jonas Falk/ });
    const text = unique('Neu von Jonas');
    const sentAt = Date.now();
    await post(theirs, 'plattform', text);
    const pill = reader.getByRole('button', { name: /^1 neue Nachricht/ });
    await expect(pill).toBeVisible({ timeout: 5_000 });
    testInfo.annotations.push({ type: 'second tab', description: `the pill showed after ${Date.now() - sentAt} ms` });
    await expect(said(reader, 'plattform', text)).toHaveCount(1);
    expect(await reader.evaluate(() => window.scrollY), 'the page did not move').toBe(0);
    await guard.axe('with the pill', reader);

    // The pill must take a tap where it shows, not the bar under it.
    const covered = await pill.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return hit === null || el.contains(hit) ? null : (hit.closest('[aria-label]')?.getAttribute('aria-label') ?? hit.tagName);
    });
    if (width(testInfo) === 'phone') {
      // Known defect, found here: on a phone the pill sits under the fixed
      // bottom bar (Schnellnavigation, z-30), which takes the tap. A fix in
      // screens/chat/channel.tsx turns this red: then drop the test.fail.
      test.fail(true, 'the pill sits under the phone bar; to be fixed in screens/chat/channel.tsx');
    }
    expect(covered, 'what covers the pill').toBeNull();
    await (width(testInfo) === 'phone' ? pill.tap() : pill.click());
    await expect(said(reader, 'plattform', text)).toBeInViewport();
    await expect(said(reader, 'plattform', text)).toBeFocused();
    await expect(pill).toHaveCount(0);
  } finally {
    await colleague.close();
  }
});
