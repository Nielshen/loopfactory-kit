import { describe, expect, test } from 'bun:test';
import { createClient } from '@/api/client';
import { createFixtureFetch, FIXTURE_MARK, matchRoute, pickScenario } from './fixture-fetch';
import { catalogue } from './fixtures';
import { scenario } from '../../test/render';

const demo = () => createClient({ fetch: createFixtureFetch({ files: scenario('demo') }) });

describe('the fixture responder', () => {
  test('matches the route map, with the path parameter decoded', () => {
    expect(matchRoute('GET', '/api/v1/projects')).toEqual({ route: 'projects', id: undefined });
    expect(matchRoute('GET', '/api/v1/projects/mara-b2b/monitoring')).toEqual({ route: 'monitoring', id: 'mara-b2b' });
    expect(matchRoute('POST', '/api/v1/offen/i%2Dx/actions')).toEqual({ route: 'offen.action', id: 'i-x' });
    expect(matchRoute('DELETE', '/api/v1/offen/i-x/actions/k%3A1')).toEqual({ route: 'offen.undo', id: 'i-x', action: 'k:1' });
    expect(matchRoute('POST', '/api/v1/projects')).toBeUndefined();
    expect(matchRoute('GET', '/api/v1/projects/a/b')).toBeUndefined();
  });

  test('answers a read through the client and its guards, with an ETag that makes the next one a 304', async () => {
    const client = demo();
    const first = await client.request('session');
    if (!first.ok) throw new Error(first.error.message);
    expect(first.value.user.name).toBe('Mara Lindqvist');
    expect(first.etag).toStartWith('"fx-');
    const again = await client.request('session', { cached: { value: first.value, etag: first.etag ?? '' } });
    expect(again.ok && again.notModified).toBe(true);
  });

  test('a project comes from the list, deployments and messages are filtered to their id', async () => {
    const client = demo();
    const project = await client.request('project', { params: { id: 'lager' } });
    expect(project.ok && project.value.name).toBe('Lager');
    const deploys = await client.request('deployments', { params: { id: 'mara-b2b' } });
    expect(deploys.ok && deploys.value.items.map((d) => d.project)).toEqual(['mara-b2b', 'mara-b2b', 'mara-b2b']);
    const messages = await client.request('chat.messages', { params: { id: 'shop' } });
    expect(messages.ok && new Set(messages.value.items.map((m) => m.channel))).toEqual(new Set(['shop']));
    const missing = await client.request('project', { params: { id: 'nirgends' } });
    expect(!missing.ok && missing.error.code).toBe('not-found');
  });

  test('an Offen action takes the item out; a message is appended once per key', async () => {
    const client = demo();
    const done = await client.request('offen.action', { params: { id: 'alert-00000000000da001' }, body: { action: 'done' }, key: 'k-1' });
    expect(done.ok && done.value).toEqual({ actionId: 'k-1', item: 'alert-00000000000da001' });
    const offen = await client.request('offen');
    expect(offen.ok && offen.value.items.some((i) => i.id === 'alert-00000000000da001')).toBe(false);

    const send = () => client.request('chat.send', { params: { id: 'lager' }, body: { text: 'Ja, ab April.' }, key: 'msg-1' });
    const sent = await send();
    await send();
    const page = await client.request('chat.messages', { params: { id: 'lager' } });
    if (!sent.ok || !page.ok) throw new Error('no answer');
    expect(sent.value.author.name).toBe('Mara Lindqvist');
    expect(page.value.items.filter((m) => m.id === 'msg-1')).toHaveLength(1);
    expect(page.value.nextCursor).toBe(sent.value.seq);
    const after = await client.request('chat.messages', { params: { id: 'lager' }, query: { after: sent.value.seq } });
    expect(after.ok && after.value.items).toEqual([]);
  });

  test('Offen actions as the component takes them: a replayed key, a reused one, Rückgängig twice, and the pulse moves', async () => {
    const client = demo();
    const id = 'mention-00000000000b2b03';
    const pulse = async () => {
      const answer = await client.request('pulse');
      if (!answer.ok) throw new Error(answer.error.message);
      return answer.value;
    };
    const before = await pulse();
    const take = () => client.request('offen.action', { params: { id }, body: { action: 'choose', choice: 'netto' }, key: 'k-1' });
    expect((await take()).ok).toBe(true);
    // The same key and action: the same answer, one action.
    const replay = await take();
    expect(replay.ok && replay.value).toEqual({ actionId: 'k-1', item: id });
    const moved = await pulse();
    expect(moved.offen).toEqual({ mine: before.offen.mine - 1, others: before.offen.others, rev: String(Number(before.offen.rev) + 1) });
    // The key for another action, an action the item does not offer, an item of someone else.
    const reused = await client.request('offen.action', { params: { id }, body: { action: 'ignore' }, key: 'k-1' });
    expect(!reused.ok && reused.status).toBe(409);
    const task = await client.request('offen.action', { params: { id: 'task-00000000000d7001' }, body: { action: 'ignore' }, key: 'k-2' });
    expect(!task.ok && task.status).toBe(400);
    const others = await client.request('offen.action', { params: { id: 'alert-00000000000da002' }, body: { action: 'done' }, key: 'k-3' });
    expect(!others.ok && others.status).toBe(403);

    const undo = () => client.request('offen.undo', { params: { id, actionId: 'k-1' } });
    expect((await undo()).ok).toBe(true);
    const again = await undo();
    expect(again.ok && again.value).toEqual({ actionId: 'k-1', item: id });
    const offen = await client.request('offen');
    expect(offen.ok && offen.value.items[1]?.id).toBe(id);
    expect((await pulse()).offen.mine).toBe(before.offen.mine);
    const unknown = await client.request('offen.undo', { params: { id, actionId: 'k-9' } });
    expect(!unknown.ok && unknown.status).toBe(404);
  });

  test('a message moves its channel in the pulse and the list; a read mark moves readSeq', async () => {
    const client = demo();
    const sent = await client.request('chat.send', { params: { id: 'lager' }, body: { text: 'Neu.' }, key: 'msg-2' });
    if (!sent.ok) throw new Error(sent.error.message);
    const pulse = await client.request('pulse');
    expect(pulse.ok && pulse.value.channels.find((c) => c.id === 'lager')?.lastSeq).toBe(sent.value.seq);
    await client.request('chat.read', { params: { id: 'lager' }, body: { seq: sent.value.seq } });
    const channels = await client.request('chat.channels');
    expect(channels.ok && channels.value.items.find((c) => c.id === 'lager')).toMatchObject({ lastSeq: sent.value.seq, readSeq: sent.value.seq, unread: 0 });
  });

  test('overrides replace a file; what is not a route is a 404 with an error envelope', async () => {
    const fetch = createFixtureFetch({ files: scenario('demo'), overrides: { glance: { nope: true } } });
    const client = createClient({ fetch });
    const glance = await client.request('glance');
    expect(!glance.ok && glance.error.code).toBe('malformed');
    const response = await fetch('/api/v1/nirgends', { method: 'GET' });
    expect(response.status).toBe(404);
    expect(response.headers.get('x-lf-fixture')).toBe(FIXTURE_MARK);
    expect((await response.json()).error.code).toBe('not-found');
  });

  test('?scenario= picks a world of the catalogue, demo otherwise', () => {
    expect(pickScenario('?scenario=default', ['default', 'demo'], 'demo')).toBe('default');
    expect(pickScenario('?scenario=../etc', ['default', 'demo'], 'demo')).toBe('demo');
    expect(pickScenario('', ['default', 'demo'], 'demo')).toBe('demo');
  });

  test('the catalogue groups files by scenario and name', () => {
    expect(catalogue({ '../../../fixtures/api/v1/demo/session.json': 1, '../../../fixtures/api/v1/default/monitoring.json': 2 })).toEqual({
      demo: { session: 1 },
      default: { monitoring: 2 },
    });
  });
});
