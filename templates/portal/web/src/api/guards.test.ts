import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MIN_INTERVAL_MS, decode, errorEnvelope, hasForbiddenKey, isRecord, type Decoder } from '@/api/guards';
import { ROUTES, type RouteKey } from '@/api/routes';

const FIXTURES = join(import.meta.dir, '../../../fixtures/api/v1/default');
const ANSWERS = readdirSync(FIXTURES)
  .filter((name) => name.endsWith('.json') && !name.endsWith('.request.json'))
  .map((name) => name.slice(0, -'.json'.length))
  .sort();
const read = (name: string): unknown => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const isRoute = (name: string): name is RouteKey => Object.hasOwn(ROUTES, name);

/** The decoder of a fixture: the route of the same name, or the error envelope. */
function decoderOf(name: string): Decoder<unknown> {
  if (name === 'error') return errorEnvelope;
  if (!isRoute(name)) throw new Error(`no route for the fixture ${name}`);
  return ROUTES[name].answer;
}

const passes = (name: string, value: unknown): boolean => decode(decoderOf(name), value).ok;

type Path = (string | number)[];

/** Every path to a plain object inside `value`, the root first. */
function objectPaths(value: unknown, path: Path = []): Path[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => objectPaths(item, [...path, index]));
  if (!isRecord(value)) return [];
  return [path, ...Object.entries(value).flatMap(([key, item]) => objectPaths(item, [...path, key]))];
}

/** A copy of `value` with `change` applied to the object at `path`. */
function edit(value: unknown, path: Path, change: (target: Record<string, unknown>) => void): unknown {
  const copy: unknown = JSON.parse(JSON.stringify(value));
  let target: unknown = copy;
  for (const step of path) target = Array.isArray(target) ? target[Number(step)] : isRecord(target) ? target[step] : undefined;
  if (!isRecord(target)) throw new Error(`no object at ${path.join('.')}`);
  change(target);
  return copy;
}

/** A body as the wire carries it: `JSON.parse` makes `__proto__` an own key. */
const withRawKey = (value: unknown, path: Path, key: string): unknown =>
  JSON.parse(JSON.stringify(edit(value, path, (target) => (target['marker'] = 1))).replace('"marker":1', `"${key}":{}`));

describe('the decoders against the BFF fixtures', () => {
  test('every route has a fixture and every answer fixture a route', () => {
    expect(ANSWERS.filter((name) => name !== 'error')).toEqual(Object.keys(ROUTES).sort());
  });

  test.each(ANSWERS)('%s.json decodes to itself, with no note', (name) => {
    expect(decode(decoderOf(name), read(name))).toEqual({ ok: true, value: read(name), notes: [] });
  });

  test.each(ANSWERS)('%s.json with an unknown field at any depth decodes without it', (name) => {
    for (const path of objectPaths(read(name))) {
      const decoded = decode(decoderOf(name), edit(read(name), path, (target) => (target['addedInV1'] = 1)));
      expect(decoded).toEqual({ ok: true, value: read(name), notes: [] });
    }
  });

  test.each(ANSWERS)('%s.json with __proto__, constructor or prototype at any depth fails', (name) => {
    for (const path of objectPaths(read(name))) {
      for (const key of ['__proto__', 'constructor', 'prototype']) {
        expect(passes(name, withRawKey(read(name), path, key))).toBe(false);
        // Under a field this build does not know, too.
        const nested = edit(read(name), path, (target) => (target['addedInV1'] = { deeper: [{ marker: 1 }] }));
        expect(passes(name, JSON.parse(JSON.stringify(nested).replace('"marker":1', `"${key}":{"x":1}`)))).toBe(false);
      }
    }
  });

  test.each(ANSWERS)('%s.json with any field at any depth set to null fails', (name) => {
    for (const path of objectPaths(read(name))) {
      const keys: string[] = [];
      edit(read(name), path, (target) => keys.push(...Object.keys(target)));
      for (const key of keys) expect(passes(name, edit(read(name), path, (target) => (target[key] = null)))).toBe(false);
    }
  });

  test.each(ANSWERS)('%s.json fails as an array, a string or null', (name) => {
    for (const wrong of [[read(name)], 'x', null, undefined, 1]) expect(passes(name, wrong)).toBe(false);
  });
});

describe('the decoders in detail', () => {
  const session = read('session');

  test('a missing required field fails, a missing optional one passes', () => {
    expect(passes('session', edit(session, ['user'], (user) => delete user['loginName']))).toBe(false);
    expect(passes('deployments', edit(read('deployments'), [], (page) => delete page['nextCursor']))).toBe(true);
  });

  test('a refusal names where it was', () => {
    const decoded = decode(ROUTES.session.answer, edit(session, ['user'], (user) => (user['name'] = 7)));
    expect(decoded).toEqual({ ok: false, reason: 'refused at user.name' });
  });

  test('hasForbiddenKey looks into arrays and unknown fields', () => {
    expect(hasForbiddenKey({ a: [{ b: { c: 1 } }] })).toBe(false);
    expect(hasForbiddenKey(JSON.parse('{"a":[{"b":{"__proto__":1}}]}'))).toBe(true);
  });

  test('counts are whole numbers from 0, intervals at least 1 s', () => {
    const pulse = read('pulse');
    expect(passes('pulse', edit(pulse, ['offen'], (o) => (o['mine'] = -1)))).toBe(false);
    expect(passes('pulse', edit(pulse, ['offen'], (o) => (o['mine'] = 1.5)))).toBe(false);
    expect(passes('pulse', edit(pulse, [], (p) => (p['pollMs'] = -1)))).toBe(false);
    expect(passes('pulse', edit(pulse, [], (p) => (p['pollMs'] = '4000')))).toBe(false);
    const fast = decode(ROUTES.pulse.answer, edit(pulse, [], (p) => (p['pollMs'] = 0)));
    expect(fast.ok && fast.value.pollMs).toBe(MIN_INTERVAL_MS);
    expect(fast.ok && fast.notes).toEqual([{ path: 'pollMs', kind: 'fallback', value: '0' }]);
    const step = edit(read('monitoring'), ['panels', 0], (p) => (p['stepSeconds'] = 0));
    expect(passes('monitoring', step)).toBe(false);
  });

  test('a panel value is a finite number or null', () => {
    const panel = (values: unknown[]) => edit(read('monitoring'), ['panels', 0], (p) => (p['values'] = values));
    expect(passes('monitoring', panel([1, null, 2.5]))).toBe(true);
    expect(passes('monitoring', panel([1, 'x']))).toBe(false);
  });

  test('error fields are a map of strings, and an unknown code refuses the envelope', () => {
    const error = (fields: unknown, code = 'invalid') => ({ error: { code, message: 'm', requestId: 'r', fields } });
    expect(decode(errorEnvelope, error({ text: 'leer' })).ok).toBe(true);
    expect(decode(errorEnvelope, error({ text: 1 })).ok).toBe(false);
    expect(decode(errorEnvelope, error(['text'])).ok).toBe(false);
    expect(decode(errorEnvelope, error(undefined, 'teapot')).ok).toBe(false);
  });
});

describe('values of a later build (tolerant reader)', () => {
  test('an unknown health shows as unknown, and is noted', () => {
    const decoded = decode(ROUTES.glance.answer, edit(read('glance'), ['projects', 0], (p) => (p['health'] = 'degraded')));
    expect(decoded.ok && decoded.value.projects[0]?.health).toBe('unknown');
    expect(decoded.ok && decoded.notes).toEqual([{ path: 'projects.0.health', kind: 'fallback', value: 'degraded' }]);
  });

  test.each([
    ['project', ['environments', 0], 'kind', 'sandbox'],
    ['project', [], 'kind', 'app'],
    ['monitoring', ['alerts', 0], 'severity', 'warn'],
    ['monitoring', ['alerts', 0], 'state', 'pending'],
    ['deployments', ['items', 0], 'outcome', 'progressing'],
    ['pulse', ['sections'], 'chat', 'stale'],
    ['chat.channels', ['items', 0], 'kind', 'general'],
    ['intents.status', [], 'state', 'pending'],
  ] as const)('%s: an unknown %s.%s becomes %s', (name, path, key, fallback) => {
    const decoded = decode(decoderOf(name), edit(read(name), [...path], (target) => (target[key] = 'later')));
    expect(decoded.ok).toBe(true);
    const value = decoded.ok ? decoded.value : undefined;
    let target: unknown = value;
    for (const step of path) target = Array.isArray(target) ? target[Number(step)] : isRecord(target) ? target[step] : undefined;
    expect(isRecord(target) ? target[key] : undefined).toBe(fallback);
  });

  test('an unknown role is dropped and grants nothing', () => {
    const decoded = decode(ROUTES.session.answer, edit(session(), [], (s) => (s['roles'] = ['root', 'lesen'])));
    expect(decoded.ok && decoded.value.roles).toEqual(['lesen']);
    expect(decoded.ok && decoded.notes).toEqual([
      { path: 'roles.0', kind: 'unknown', value: 'root' },
      { path: 'roles.0', kind: 'dropped', value: '' },
    ]);
  });

  test('an Offen item of an unknown source type or reason is dropped, an unknown action only', () => {
    const offen = read('offen');
    const count = (value: unknown) => {
      const decoded = decode(ROUTES.offen.answer, value);
      return decoded.ok ? decoded.value.items.length : -1;
    };
    const all = count(offen);
    expect(all).toBeGreaterThan(1);
    expect(count(edit(offen, ['items', 0, 'source'], (s) => (s['type'] = 'review')))).toBe(all - 1);
    expect(count(edit(offen, ['items', 0], (i) => (i['reason'] = 'blocked')))).toBe(all - 1);
    const actions = decode(ROUTES.offen.answer, edit(offen, ['items', 0], (i) => (i['actions'] = ['snooze', 'done'])));
    expect(actions.ok && actions.value.items[0]?.actions).toEqual(['done']);
  });

  test('a message of an unknown body type is dropped from its page', () => {
    const page = read('chat.messages');
    const decoded = decode(ROUTES['chat.messages'].answer, edit(page, ['items', 0, 'body'], (b) => (b['type'] = 'poll')));
    const before = decode(ROUTES['chat.messages'].answer, page);
    expect(decoded.ok && before.ok && decoded.value.items.length).toBe(before.ok ? before.value.items.length - 1 : -1);
    expect(decoded.ok && decoded.notes.map((n) => n.kind)).toEqual(['unknown', 'dropped']);
  });

  test('a single answer of an unknown type fails: there is no list to drop it from', () => {
    expect(passes('chat.send', edit(read('chat.send'), ['body'], (b) => (b['type'] = 'poll')))).toBe(false);
  });

  test('a panel of an unknown name is dropped; an alert loses only its unknown panel', () => {
    const monitoring = read('monitoring');
    const panels = decode(ROUTES.monitoring.answer, edit(monitoring, ['panels', 0], (p) => (p['name'] = 'gpu')));
    const all = decode(ROUTES.monitoring.answer, monitoring);
    expect(panels.ok && all.ok && panels.value.panels.length).toBe(all.ok ? all.value.panels.length - 1 : -1);
    const alert = decode(ROUTES.monitoring.answer, edit(monitoring, ['alerts', 0], (a) => (a['panel'] = 'gpu')));
    expect(alert.ok && all.ok && alert.value.alerts.length).toBe(all.ok ? all.value.alerts.length : -1);
    expect(alert.ok && alert.value.alerts[0]?.panel).toBeUndefined();
  });

  function session(): unknown {
    return read('session');
  }
});
