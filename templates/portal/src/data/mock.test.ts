import { expect, test } from 'bun:test';
import { createMockSource } from './mock';

test('environments run from sandboxes to dev to prod', async () => {
  const order = { sandbox: 0, dev: 1, prod: 2 };
  for (const app of await createMockSource().apps()) {
    const ranks = app.environments.map((e) => order[e.kind]);
    expect(ranks).toEqual([...ranks].sort());
    expect(app.environments.filter((e) => e.kind === 'prod')).toHaveLength(1);
  }
});

test('every ball item belongs to a known app or to the console', async () => {
  const source = createMockSource();
  const ids = new Set((await source.apps()).map((a) => a.id));
  for (const item of await source.ball()) {
    expect(item.appId === null || ids.has(item.appId)).toBe(true);
  }
});

test('acting closes an item and reopen brings it back', async () => {
  const source = createMockSource();
  await source.act('b1', 'done');
  expect((await source.ball()).some((item) => item.id === 'b1')).toBe(false);
  await source.reopen('b1');
  expect((await source.ball()).some((item) => item.id === 'b1')).toBe(true);
});

test('only fictitious .test domains', async () => {
  const urls = (await createMockSource().apps()).flatMap((a) => [...a.links.map((l) => l.url), ...a.environments.map((e) => e.url)]);
  for (const url of urls) expect(new URL(url).hostname).toMatch(/\.test$|^nordwerk\.test$/);
});
