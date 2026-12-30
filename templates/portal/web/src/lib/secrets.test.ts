import { describe, expect, test } from 'bun:test';
import { guardRequest } from '@loopfactory/console-protocol';
import { clientError } from '@/api/errors';
import { nameProblem, placeKey, readAnswer, valueProblem, versionOf } from './secrets';

const request = { project: 'shop', env: 'prod', name: 'mail-key', version: 0, value: 'x' };
const takes = (change: Record<string, unknown>) => guardRequest('secrets.set', { ...request, ...change }).ok;

describe('the rules of the protocol', () => {
  test.each(['a', 'mail-key', 'k2', 'a'.repeat(32), '', 'a'.repeat(33), 'Mail', 'mail_key', '-a', 'a-', '2a', 'a b', 'ä', 'a\n'])(
    'the name %j',
    (name) => {
      expect(nameProblem(name) === null).toBe(takes({ name }));
    },
  );

  test.each<[string, string]>([
    ['one line', 'sk-1'],
    ['a key file', '-----BEGIN\r\n\tx\n-----END\n'],
    ['the longest', 'x'.repeat(32 * 1024)],
    ['one more', 'x'.repeat(32 * 1024 + 1)],
    ['too long only in UTF-8', 'ä'.repeat(16 * 1024 + 1)],
    ['nothing', ''],
    ['blank', ' \n\t'],
    ['a null', 'a\0b'],
    ['an escape', 'a\u001bb'],
    ['a C1 control', 'a\u0085b'],
    ['half a character', 'a\ud800b'],
    ['a whole one', 'a\u{1f511}b'],
  ])('the value: %s', (_, value) => {
    expect(valueProblem(value) === null).toBe(takes({ value }));
  });

  test('a problem names its rule', () => {
    expect([nameProblem(''), nameProblem('A')]).toEqual(['missing', 'wrong']);
    expect([valueProblem(' '), valueProblem('x'.repeat(40_000)), valueProblem('\0')]).toEqual(['missing', 'long', 'signs']);
  });
});

test('a version to replace is a whole number from 1 to 2^32 - 1', () => {
  expect(['1', ' 12 ', '4294967295'].map(versionOf)).toEqual([1, 12, 4294967295]);
  expect(['', '0', '-1', '1.5', '1e3', '01', '4294967296', 'x'].map(versionOf)).toEqual(Array(8).fill(null));
});

test('a place has one key', () => {
  expect(placeKey({ project: 'shop', env: 'prod', name: 'mail-key' })).toBe('shop prod mail-key');
});

test('only an answer that says so is "not set"', () => {
  const kind = (status: number) => readAnswer({ ok: false, status, error: clientError('unavailable', '') }).kind;
  expect([400, 401, 403, 404, 413, 424, 429].map(kind)).toEqual(Array(7).fill('refused'));
  expect(kind(409)).toBe('taken');
  expect(kind(501)).toBe('absent');
  // No answer, an unreadable 200, a proxy's time-out, the server's own failures.
  expect([0, 200, 408, 418, 500, 502, 503, 504].map(kind)).toEqual(Array(8).fill('unknown'));
});
