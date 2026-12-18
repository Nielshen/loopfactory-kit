import { describe, expect, test } from 'bun:test';
import { api, validNoteId } from './api';

function fakeFetch(status: number, body: unknown, seen: { path?: string; init?: RequestInit } = {}) {
  return async (path: string, init?: RequestInit) => {
    seen.path = path;
    seen.init = init;
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
}

describe('api', () => {
  test('returns the value on success', async () => {
    const result = await api(fakeFetch(200, { message: 'Hello, world' })).hello();
    expect(result).toEqual({ ok: true, value: { message: 'Hello, world' } });
  });

  test('passes the component error through', async () => {
    const result = await api(fakeFetch(404, { error: { code: 'not-found', message: 'no such note' } })).getNote('x');
    expect(result).toEqual({ ok: false, status: 404, error: { code: 'not-found', message: 'no such note' } });
  });

  test('sends notes as JSON with PUT', async () => {
    const seen: { path?: string; init?: RequestInit } = {};
    await api(fakeFetch(200, { id: 'a', text: 'hi' }, seen)).putNote('a', 'hi');
    expect(seen.path).toBe('/api/notes/a');
    expect(seen.init?.method).toBe('PUT');
    expect(seen.init?.body).toBe('{"text":"hi"}');
  });

  test('a network failure is an error, not a throw', async () => {
    const result = await api(() => Promise.reject(new Error('offline'))).hello();
    expect(result.ok).toBe(false);
  });

  test('a body that is not JSON still gives a status', async () => {
    const result = await api(async () => new Response('bad gateway', { status: 502 })).hello();
    expect(result).toEqual({ ok: false, status: 502, error: { code: 'http', message: 'HTTP 502' } });
  });
});

test('note ids match the component rule', () => {
  expect(validNoteId('note-1')).toBe(true);
  expect(validNoteId('')).toBe(false);
  expect(validNoteId('Note')).toBe(false);
  expect(validNoteId('a/b')).toBe(false);
  expect(validNoteId('a'.repeat(65))).toBe(false);
});
