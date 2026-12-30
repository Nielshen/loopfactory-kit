import { describe, expect, test } from 'bun:test';
import { clientError } from '@/api/errors';
import { createSecretLog, holds, ownerOf } from './secret-log';
import { answered, nextVersion, readAnswer, started, type SecretAnswer } from './secrets';

const PLACE = { project: 'shop', env: 'prod', name: 'mail-key' };
const KEY = 'shop prod mail-key';
const failed = (status: number): SecretAnswer => readAnswer({ ok: false, status, error: clientError('unavailable', '') });
const set = (version: number): SecretAnswer => ({ kind: 'set', version });

type Sent = readonly [named: number, answer: SecretAnswer];

/** A log in which one person sent `answers`, one after the other, each in place of `named`. */
function sent(...answers: Sent[]) {
  const log = createSecretLog();
  const write = log.writer('mara');
  for (const [named, answer] of answers) {
    write((all) => started(all, PLACE, named));
    write((all) => answered(all, answer));
  }
  return { log, write, record: () => log.read('mara') };
}

describe('whose the record is', () => {
  test('a person in an organisation: either one another is another owner', () => {
    const session = (user: string, organisation: string) => ownerOf({ user: { id: user }, organisation: { id: organisation } } as Parameters<typeof ownerOf>[0]);
    expect(new Set([session('a', 'b'), session('a', 'c'), session('b', 'b'), session('b', 'a')]).size).toBe(4);
    expect(session('a', 'b')).toBe(session('a', 'b'));
  });

  test('nobody else reads it, and a session of somebody else drops it for good', () => {
    const { log, record } = sent([0, set(1)]);
    expect(holds(log.read('jonas'))).toBe(false);
    expect(holds(log.read(undefined))).toBe(false);
    log.keepOnly('mara');
    expect(holds(record())).toBe(true);
    log.keepOnly('jonas');
    expect(holds(record())).toBe(false);
  });

  test('a send under way when it is dropped no longer writes, not even for the same person', () => {
    const { log, write, record } = sent();
    write((all) => started(all, PLACE, 0));
    log.drop();
    write((all) => answered(all, set(1)));
    expect(holds(record())).toBe(false);
    log.writer('mara')((all) => started(all, PLACE, 0));
    write((all) => answered(all, set(1)));
    expect(record().outcome).toBeNull();
    expect(record().sending?.place).toEqual(PLACE);
  });

  test('tells who listens of each change, and of the drop', () => {
    const { log, write } = sent();
    let told = 0;
    const stop = log.subscribe(() => (told += 1));
    write((all) => started(all, PLACE, 0));
    log.drop();
    expect(told).toBe(2);
    stop();
    log.drop();
    expect(told).toBe(2);
  });
});

describe('what an answer changes', () => {
  test('a version it was told is the next one replaced; a conflict forgets it', () => {
    expect(nextVersion(sent([0, set(1)]).record(), KEY)).toBe(1);
    expect(nextVersion(sent([0, set(1)], [1, failed(409)]).record(), KEY)).toBe(0);
    expect(nextVersion(sent([0, set(1)], [1, failed(429)]).record(), KEY)).toBe(1);
  });

  test('an open attempt stays open until an answer settles it', () => {
    const open = (...then: SecretAnswer[]) => sent([0, failed(504)], ...then.map((answer) => [0, answer] as const)).record().unclear.has(KEY);
    expect([open(), open(failed(429)), open(failed(501)), open(failed(401))]).toEqual([true, true, true, true]);
    expect([open(set(1)), open(failed(409))]).toEqual([false, false]);
  });

  test('after an open attempt the next one names the same version, so at most one of them sets the value', () => {
    expect(nextVersion(sent([6, failed(504)]).record(), KEY)).toBe(6);
    expect(nextVersion(sent([0, set(1)], [1, failed(504)]).record(), KEY)).toBe(1);
  });

  test('a version is typed when this tab was not told it', () => {
    const typed = (...answers: Sent[]) => sent(...answers).record().outcome?.typed;
    expect(typed([0, failed(409)])).toBe(false);
    expect(typed([6, failed(409)])).toBe(true);
    expect(typed([0, set(1)], [1, failed(409)])).toBe(false);
  });
});

test('of an error it keeps no text of the server', () => {
  const error = { ...clientError('unavailable', 'a text that quotes'), fields: { value: 'a text that quotes' } };
  for (const status of [400, 401, 424, 429, 500, 501, 504]) {
    const { outcome, versions, unclear } = sent([0, readAnswer({ ok: false, status, error })]).record();
    expect(JSON.stringify([outcome, ...versions, ...unclear])).not.toContain('quotes');
  }
});
