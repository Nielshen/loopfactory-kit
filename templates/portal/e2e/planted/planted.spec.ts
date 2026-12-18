import type { Page, Route } from '@playwright/test';
import { expect, type FindingKind, signIn, test } from '../fixtures.ts';
import { threadInProjectChannel } from '../journeys/chat.ts';
import { everyScreen } from '../journeys/screens.ts';

/**
 * Proves the guard on the console: a deliberately broken build, served by
 * the component as it is but changed on its way to the browser, must turn
 * the journey that covers it red with the expected finding.
 *
 * | Plant | Journey | Finding |
 * |---|---|---|
 * | an inline script in `index.html` | AC-3, every screen | `csp` |
 * | the label of the send button removed from the bundle | AC-11, a thread in #shop | `axe` `button-name` |
 */
interface Plant {
  name: string;
  /** The served files it changes. */
  url: (url: URL) => boolean;
  plant: (text: string) => string;
  journey: (page: Page, guard: Parameters<typeof threadInProjectChannel>[1]) => Promise<void>;
  kind: FindingKind;
  detail: string;
}

const plants: Plant[] = [
  {
    name: 'an inline script in index.html turns AC-3 red',
    // index.html, which the component serves for every screen's path.
    url: (url) => url.origin !== process.env['LOGIN_ORIGIN'] && !/^\/(api|auth)\//.test(url.pathname) && !/\.\w+$/.test(url.pathname),
    plant: (html) => html.replace('</head>', '<script>document.title = "planted";</script></head>'),
    journey: async (page, guard) => {
      await signIn(page);
      await everyScreen(page, guard, 'desktop', false);
    },
    kind: 'csp',
    detail: 'script-src-elem blocked inline',
  },
  {
    name: 'the send button without its label turns AC-11 red',
    url: (url) => /^\/assets\/index-[\w-]+\.js$/.test(url.pathname),
    // As Vite writes the composer's button: `"aria-label":z(`chat.composer.send`),`.
    plant: (js) => js.replace(/"aria-label":[\w$]+\(`chat\.composer\.send`\),/, ''),
    journey: threadInProjectChannel,
    kind: 'axe',
    detail: 'button-name',
  },
];

for (const { name, url, plant, journey, kind, detail } of plants) {
  test(name, async ({ page, guard }, testInfo) => {
    let planted = 0;
    await page.route(url, async (route: Route) => {
      const response = await route.fetch();
      const text = await response.text();
      const changed = plant(text);
      if (changed === text) return route.fulfill({ response });
      planted += 1;
      // The body is new and plain: its gzip encoding and length no longer hold.
      const headers = Object.fromEntries(Object.entries(response.headers()).filter(([key]) => key !== 'content-encoding' && key !== 'content-length'));
      await route.fulfill({ response, headers, body: changed });
    });
    // The journey's own expectations may fail on the broken build too: what
    // counts is that the guard names the fault.
    await journey(page, guard).catch((error: unknown) => testInfo.annotations.push({ type: 'journey', description: String(error) }));
    expect(planted, 'the plant changed a served file').toBeGreaterThan(0);
    const found = guard.take();
    await testInfo.attach('planted.json', { body: JSON.stringify(found, null, 2), contentType: 'application/json' });
    expect(found.filter((finding) => finding.kind === kind && finding.detail.includes(detail)), JSON.stringify(found)).not.toEqual([]);
  });
}
