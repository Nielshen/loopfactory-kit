import { expect, test, type FindingKind } from '../fixtures.ts';
import { firstJourney } from '../journeys/first.ts';

/**
 * Proves the guard: each fault, planted into the `index.html` the component
 * serves, must turn the first journey red with the expected finding. The
 * component's headers, the CSP among them, stay as they are unless a plant
 * widens the CSP (`csp`) to reach a detector behind it.
 */
interface Plant {
  name: string;
  plant: (html: string) => string;
  csp?: (policy: string) => string;
  kind: FindingKind;
  detail: string;
}

const image = '<img src="https://example.com/planted.png" alt="planted"><div id="root">';

const plants: Plant[] = [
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
    plant: (html) => html.replace('<div id="root">', image),
    kind: 'foreign-request',
    detail: 'example.com',
  },
  {
    // With the CSP widened, the request reaches the guard's route, which
    // records it and stops it there.
    name: 'an image from another origin the CSP allows',
    plant: (html) => html.replace('<div id="root">', image),
    csp: (policy) => policy.replace("img-src 'self'", "img-src 'self' https://example.com"),
    kind: 'foreign-request',
    detail: 'example.com',
  },
];

for (const { name, plant, csp, kind, detail } of plants) {
  test(`${name} turns the first journey red`, async ({ page, guard }, testInfo) => {
    await page.route(
      (url) => url.pathname === '/',
      async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        const planted = plant(html);
        expect(planted, 'the plant changed the page').not.toBe(html);
        const headers = response.headers();
        const policy = headers['content-security-policy'] ?? '';
        if (csp) {
          headers['content-security-policy'] = csp(policy);
          expect(headers['content-security-policy'], 'the plant widened the CSP').not.toBe(policy);
        }
        await route.fulfill({ response, headers, body: planted });
      },
    );
    await firstJourney(page, guard, 'planted');
    const found = guard.take();
    await testInfo.attach('planted.json', { body: JSON.stringify(found, null, 2), contentType: 'application/json' });
    expect(found.filter((finding) => finding.kind === kind && finding.detail.includes(detail)), JSON.stringify(found)).not.toEqual([]);
    if (csp) expect(found.filter((finding) => finding.kind === 'csp'), 'the widened CSP let it through').toEqual([]);
  });
}
