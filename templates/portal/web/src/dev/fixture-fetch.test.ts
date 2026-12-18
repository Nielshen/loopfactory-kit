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
    const done = await client.request('offen.action', { params: { id: 'i-alert-fx-da-1' }, body: { action: 'done' }, key: 'k-1' });
    expect(done.ok && done.value).toEqual({ actionId: 'k-1', item: 'i-alert-fx-da-1' });
    const offen = await client.request('offen');
    expect(offen.ok && offen.value.items.some((i) => i.id === 'i-alert-fx-da-1')).toBe(false);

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
