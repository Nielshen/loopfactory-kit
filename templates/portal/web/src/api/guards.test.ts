import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { errorEnvelope, isRecord, type Guard } from '@/api/guards';
import { ROUTES, type RouteKey } from '@/api/routes';

const FIXTURES = join(import.meta.dir, '../../../fixtures/api/v1/default');
const ANSWERS = readdirSync(FIXTURES)
  .filter((name) => name.endsWith('.json') && !name.endsWith('.request.json'))
  .map((name) => name.slice(0, -'.json'.length))
  .sort();
const read = (name: string): unknown => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const isRoute = (name: string): name is RouteKey => Object.hasOwn(ROUTES, name);

/** The guard of a fixture: the route of the same name, or the error envelope. */
function guardOf(name: string): Guard<unknown> {
  if (name === 'error') return errorEnvelope;
  if (!isRoute(name)) throw new Error(`no route for the fixture ${name}`);
  return ROUTES[name].answer;
}

/** Every path to a plain object inside `value`, the root first. */
function objectPaths(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(value)) return value.flatMap((item, index) => objectPaths(item, [...path, index]));
  if (!isRecord(value)) return [];
  return [path, ...Object.entries(value).flatMap(([key, item]) => objectPaths(item, [...path, key]))];
}

/** A copy of `value` with `change` applied to the object at `path`. */
function edit(value: unknown, path: (string | number)[], change: (target: Record<string, unknown>) => void): unknown {
  const copy: unknown = JSON.parse(JSON.stringify(value));
  let target: unknown = copy;
  for (const step of path) target = Array.isArray(target) ? target[Number(step)] : isRecord(target) ? target[step] : undefined;
  if (!isRecord(target)) throw new Error(`no object at ${path.join('.')}`);
  change(target);
  return copy;
}

describe('the guards against the BFF fixtures', () => {
  test('every route has a fixture and every answer fixture a route', () => {
    expect(ANSWERS.filter((name) => name !== 'error')).toEqual(Object.keys(ROUTES).sort());
  });

  test.each(ANSWERS)('%s.json passes its guard', (name) => {
    expect(guardOf(name)(read(name))).toBe(true);
  });

  test.each(ANSWERS)('%s.json with an unknown field at any depth still passes', (name) => {
    for (const path of objectPaths(read(name))) {
      expect(guardOf(name)(edit(read(name), path, (target) => (target['addedInV1'] = 1)))).toBe(true);
    }
  });

  test.each(ANSWERS)('%s.json with __proto__, constructor or prototype at any depth fails', (name) => {
    for (const path of objectPaths(read(name))) {
      for (const key of ['constructor', 'prototype']) {
        expect(guardOf(name)(edit(read(name), path, (target) => (target[key] = {})))).toBe(false);
      }
      // JSON.parse makes `__proto__` an own key, as an attacker's body would.
      const json = JSON.stringify(edit(read(name), path, (target) => (target['marker'] = 1)));
      expect(guardOf(name)(JSON.parse(json.replace('"marker":1', '"__proto__":{}')))).toBe(false);
    }
  });

  test.each(ANSWERS)('%s.json with any field at any depth set to null fails', (name) => {
    for (const path of objectPaths(read(name))) {
      const keys: string[] = [];
      edit(read(name), path, (target) => keys.push(...Object.keys(target)));
      for (const key of keys) expect(guardOf(name)(edit(read(name), path, (target) => (target[key] = null)))).toBe(false);
    }
  });

  test.each(ANSWERS)('%s.json fails as an array, a string or null', (name) => {
    for (const wrong of [[read(name)], 'x', null, undefined, 1]) expect(guardOf(name)(wrong)).toBe(false);
  });
});

describe('the guards in detail', () => {
  const session = read('session');
  const monitoring = read('monitoring');
  const pass = (value: unknown) => ROUTES.session.answer(value);

  test('a missing required field fails, a missing optional one passes', () => {
    expect(pass(edit(session, ['user'], (user) => delete user['loginName']))).toBe(false);
    const deployments = read('deployments');
    expect(ROUTES.deployments.answer(edit(deployments, [], (page) => delete page['nextCursor']))).toBe(true);
  });

  test('a string outside a closed list fails', () => {
    expect(pass(edit(session, [], (s) => (s['roles'] = ['owner', 'root'])))).toBe(false);
    expect(errorEnvelope({ error: { code: 'teapot', message: 'm', requestId: 'r' } })).toBe(false);
  });

  test('a number must be finite, and a panel value a number or null', () => {
    expect(pass(edit(session, ['poll'], (poll) => (poll['focusedMs'] = '4000')))).toBe(false);
    const panel = (values: unknown[]) => edit(monitoring, ['panels', 0], (p) => (p['values'] = values));
    expect(ROUTES.monitoring.answer(panel([1, null, 2.5]))).toBe(true);
    expect(ROUTES.monitoring.answer(panel([1, 'x']))).toBe(false);
  });

  test('a tagged union takes each tag with its own fields only', () => {
    const page = read('chat.messages');
    const body = (value: unknown) => edit(page, ['items', 0], (m) => (m['body'] = value));
    expect(ROUTES['chat.messages'].answer(body({ type: 'text', text: 'hi', mentions: [] }))).toBe(true);
    expect(ROUTES['chat.messages'].answer(body({ type: 'text', title: 'hi' }))).toBe(false);
    expect(ROUTES['chat.messages'].answer(body({ type: 'poll', text: 'hi', mentions: [] }))).toBe(false);
  });

  test('error fields are a map of strings', () => {
    const error = (fields: unknown) => ({ error: { code: 'invalid', message: 'm', requestId: 'r', fields } });
    expect(errorEnvelope(error({ text: 'leer' }))).toBe(true);
    expect(errorEnvelope(error({ text: 1 }))).toBe(false);
    expect(errorEnvelope(error(['text']))).toBe(false);
  });
});
