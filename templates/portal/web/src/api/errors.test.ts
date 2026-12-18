import { describe, expect, test } from 'bun:test';
import { answerError, codeOfStatus, type ApiErrorCode } from '@/api/errors';
import { de } from '@/text/de';

/** Every code the client reports; the record type makes the list complete. */
const CODES: Record<ApiErrorCode, 0> = {
  unauthenticated: 0,
  forbidden: 0,
  'not-found': 0,
  invalid: 0,
  conflict: 0,
  'rate-limited': 0,
  timeout: 0,
  unavailable: 0,
  internal: 0,
  gone: 0,
  network: 0,
  malformed: 0,
  aborted: 0,
};

describe('the error catalogue', () => {
  test('each error code has exactly one sentence, and no sentence is shared', () => {
    const sentences: Record<ApiErrorCode, string> = de.errors;
    expect(Object.keys(de.errors).sort()).toEqual(Object.keys(CODES).sort());
    const values = Object.values(sentences);
    expect(values.every((sentence) => sentence.trim() !== '')).toBe(true);
    expect(new Set(values).size).toBe(values.length);
  });
});

describe('the status of an answer without an envelope', () => {
  test.each([
    [400, 'invalid'],
    [401, 'unauthenticated'],
    [403, 'forbidden'],
    [404, 'not-found'],
    [405, 'invalid'],
    [408, 'timeout'],
    [409, 'conflict'],
    [410, 'gone'],
    [429, 'rate-limited'],
    [500, 'internal'],
    [502, 'unavailable'],
    [503, 'unavailable'],
    [504, 'timeout'],
    [507, 'internal'],
  ])('%d is %s', (status, code) => {
    expect<string>(codeOfStatus(status)).toBe(code);
  });

  test('takes Retry-After and the request id from the headers', () => {
    const headers = new Headers({ 'retry-after': '7', 'lf-request-id': 'r-9' });
    expect(answerError(503, '<html>', headers, 0)).toEqual({
      code: 'unavailable',
      message: 'HTTP 503',
      requestId: 'r-9',
      fields: {},
      retryAfterMs: 7000,
    });
  });
});
