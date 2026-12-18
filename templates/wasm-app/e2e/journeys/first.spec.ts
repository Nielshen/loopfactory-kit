import { test } from '../fixtures.ts';
import { firstJourney } from './first.ts';

test('the first journey: the greeting, a note saved and loaded, a reply from greeter', async ({ page, guard }, testInfo) => {
  await firstJourney(page, guard, `journey-${testInfo.project.name}`);
});
