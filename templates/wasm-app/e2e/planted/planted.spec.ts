import { expect, test, type FindingKind } from '../fixtures.ts';
import { firstJourney } from '../journeys/first.ts';

/**
 * Proves the guard: each fault, planted into the `index.html` the component
 * serves (its headers, the CSP among them, unchanged), must turn the first
 * journey red with the expected finding.
 */
const plants: { name: string; plant: (html: string) => string; kind: FindingKind; detail: string }[] = [
  {
    name: 'an inline script',
    plant: (html) => html.replace('</head>', '<script>document.title = "planted";</script></head>'),
    kind: 'csp',
    detail: 'script-src-elem blocked inline',
  },
  {
    name: 'an unlabeled button',
    plant: (html) => html.replace('<div id="root">', '<button type="button"></button><div id="root">'),
    kind: 'axe',
    detail: 'button-name',
  },
  {
    name: 'an image from another origin',
    plant: (html) => html.replace('<div id="root">', '<img src="https://example.com/planted.png" alt="planted"><div id="root">'),
    kind: 'foreign-request',
    detail: 'example.com',
  },
];

for (const { name, plant, kind, detail } of plants) {
  test(`${name} turns the first journey red`, async ({ page, guard }, testInfo) => {
    await page.route(
      (url) => url.pathname === '/',
      async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        const planted = plant(html);
        expect(planted, 'the plant changed the page').not.toBe(html);
        await route.fulfill({ response, body: planted });
      },
    );
    await firstJourney(page, guard, 'planted');
    const found = guard.take();
    await testInfo.attach('planted.json', { body: JSON.stringify(found, null, 2), contentType: 'application/json' });
    expect(found.filter((finding) => finding.kind === kind && finding.detail.includes(detail)), JSON.stringify(found)).not.toEqual([]);
  });
}
