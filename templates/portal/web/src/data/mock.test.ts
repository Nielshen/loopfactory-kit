import { expect, test } from 'bun:test';
import { createMockSource } from './mock';

test('the platform comes first, then the apps; each has one prod and its own channel', async () => {
  const source = createMockSource();
  const projects = await source.projects();
  expect(projects[0]?.kind).toBe('platform');
  const channels = new Set((await source.channels()).map((c) => c.id));
  for (const project of projects) {
    expect(project.environments.filter((e) => e.kind === 'prod')).toHaveLength(1);
    expect(channels.has(project.channelId)).toBe(true);
  }
});

test('every open item belongs to known projects and points at a known channel', async () => {
  const source = createMockSource();
  const ids = new Set((await source.projects()).map((p) => p.id));
  const channels = new Set((await source.channels()).map((c) => c.id));
  for (const item of await source.ball()) {
    for (const id of item.projectIds) expect(ids.has(id)).toBe(true);
    if (item.anchor) expect(channels.has(item.anchor.channelId)).toBe(true);
  }
});

test('acting closes an item and reopen brings it back', async () => {
  const source = createMockSource();
  await source.act('i-k8s', 'done');
  expect((await source.ball()).some((item) => item.id === 'i-k8s')).toBe(false);
  await source.reopen('i-k8s');
  expect((await source.ball()).some((item) => item.id === 'i-k8s')).toBe(true);
});

test('choosing in Offen answers the message, and answering the message closes the item', async () => {
  const source = createMockSource();
  await source.act('i-adr', 'choose', 'b');
  const adr = (await source.messages('mara-b2b')).find((m) => m.id === 'm-adr');
  expect(adr?.response).toBe('b');

  await source.respond('m-checkout', 'issue');
  expect((await source.ball()).some((item) => item.id === 'i-checkout')).toBe(false);
  await source.respond('m-checkout', null);
  expect((await source.ball()).some((item) => item.id === 'i-checkout')).toBe(true);
});

test('one finding across several projects is one item, shown in each project channel', async () => {
  const source = createMockSource();
  const cve = (await source.ball()).filter((item) => item.title.startsWith('CVE-2026-31337'));
  expect(cve).toHaveLength(1);
  expect(cve[0]?.projectIds).toEqual(['mara-b2b', 'shop', 'lager']);
  await source.act('i-cve', 'choose', 'a');
  for (const channel of ['mara-b2b', 'shop', 'lager']) {
    const card = (await source.messages(channel)).find((m) => m.kind === 'security');
    expect(card?.kind === 'security' && card.state.text).toBe('Update heute 18:00');
  }
});

test('sending the draft answers the mention', async () => {
  const source = createMockSource();
  const draft = await source.draft('mara-b2b');
  await source.send('mara-b2b', { text: draft.text, as: 'me', aiAssisted: true, sources: draft.sources });
  expect((await source.ball()).some((item) => item.id === 'i-jonas')).toBe(false);
  const last = (await source.messages('mara-b2b')).at(-1);
  expect(last?.kind === 'text' && last.aiAssisted).toBe(true);
});

test('only fictitious .test domains', async () => {
  const urls = (await createMockSource().projects()).flatMap((p) => [...p.links.map((l) => l.url), ...p.environments.map((e) => e.url)]);
  for (const url of urls) expect(new URL(url).hostname).toMatch(/\.test$/);
});

test('sharing with everyone opens a pull request; a video’s PR carries its manifest', async () => {
  const source = createMockSource();
  const find = async (id: string) => (await source.docs('mara-b2b', 'main')).find((item) => item.id === id);
  expect((await find('d-grosskunden'))?.share).toBeUndefined();
  await source.shareWithAll('mara-b2b', 'd-grosskunden');
  expect((await find('d-grosskunden'))?.share).toEqual({ number: 143, url: 'https://git.loop.test/mara-b2b/pulls/143', state: 'open', path: 'docs/praesentationen/grosskunden.md' });
  await source.shareWithAll('mara-b2b', 'd-flow');
  expect((await find('d-flow'))?.share?.path).toBe('docs/videos/freigabe-flow.json');
  await source.shareWithAll('mara-b2b', 'd-freigabe');
  expect((await find('d-freigabe'))?.share).toBeUndefined();
});

test('like a server, the mock refuses what the session may not read', async () => {
  const lea = createMockSource({ user: 'lea' });
  await expect(lea.costs()).rejects.toThrow('Kein Zugriff');
  expect((await lea.security('mara-b2b')).secrets).toEqual([]);
  await expect(lea.shareWithAll('mara-b2b', 'd-grosskunden')).rejects.toThrow('Kein Zugriff');
  const jonas = createMockSource({ user: 'jonas' });
  for (const read of [() => jonas.overview('plattform'), () => jonas.monitoring('plattform'), () => jonas.security('plattform'), () => jonas.versions('plattform')]) {
    await expect(read()).rejects.toThrow('Kein Zugriff');
  }
  expect((await jonas.security('mara-b2b')).secrets.length).toBeGreaterThan(0);
  expect((await jonas.ball()).some((item) => item.projectIds.every((id) => id === 'plattform'))).toBe(false);
  expect((await jonas.messages('plattform')).every((m) => m.kind === 'event')).toBe(true);
  expect((await jonas.channels()).find((c) => c.id === 'dm-jonas')?.name).toBe('Mara Lindqvist');
  expect((await jonas.messages('dm-lea'))).toEqual([]);
});
