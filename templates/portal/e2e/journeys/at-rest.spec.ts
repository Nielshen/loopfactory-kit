import { expect, settled, signIn, test, width } from '../fixtures.ts';

/**
 * What a platform that scales to zero shows: an app nobody used for a
 * while says "schläft", not "aus" or "gestört", and a static website is in
 * the list with its version and its address. The scenario `asleep` has one
 * app asleep, one waking, one switched off and one website.
 */
const SCREENS = [
  { name: 'at-rest-projects', path: '/projekte', heading: 'Projekte' },
  { name: 'at-rest-app', path: '/projekte/katalog', heading: 'Katalog' },
  { name: 'at-rest-website', path: '/projekte/website', heading: 'Website' },
] as const;

test('Journey: a sleeping app is healthy and calm, and a static website stands beside it', async ({ page, guard }, testInfo) => {
  await signIn(page, { scenario: 'asleep', to: '/projekte' });
  const says = (name: string) => page.getByRole('article', { name }).locator('[data-health]');
  await expect(says('Katalog')).toHaveText('schläft');
  await expect(says('Kasse')).toHaveText('wacht auf');
  await expect(says('Archiv')).toHaveText('aus');
  await expect(says('Website')).toHaveText('gesund');

  for (const screen of SCREENS) {
    await page.goto(screen.path);
    await expect(page.getByRole('heading', { level: 1, name: screen.heading })).toBeVisible();
    await settled(page);
    await guard.axe(screen.name);
    await expect(page.getByRole('main')).toMatchAriaSnapshot({ name: `${screen.name}-${width(testInfo)}.aria.yml` });
  }

  await expect(page.getByRole('article', { name: 'prod: Neue Startseite' }).getByRole('link', { name: 'website.nordwerk.test ↗' })).toHaveAttribute('href', 'https://website.nordwerk.test');
});

test('Journey: the start calls a platform with a sleeping app healthy', async ({ page }) => {
  await signIn(page, { scenario: 'asleep' });
  const apps = page.getByRole('region', { name: /^Apps/ });
  await expect(apps).toContainText('alle gesund');
  await expect(apps.getByRole('img', { name: 'Katalog: gesund' })).toBeVisible();
});
