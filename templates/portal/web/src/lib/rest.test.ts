import { describe, expect, test } from 'bun:test';
import type { Environment, EnvironmentKind, Health } from '@/api/gen';
import { projectRest, restOf } from './rest';

const env = (kind: EnvironmentKind, health: Health, ready: boolean, reason?: string): Environment => ({
  name: kind,
  kind,
  health,
  status: { ready, ...(reason === undefined ? {} : { reason }) },
});
const asleep = (kind: EnvironmentKind) => env(kind, 'ok', true, 'asleep');
const waking = (kind: EnvironmentKind) => env(kind, 'unknown', false, 'waking');
const up = (kind: EnvironmentKind) => env(kind, 'ok', true);

describe('restOf', () => {
  test('tells asleep and waking from up, switched off and not starting', () => {
    expect(restOf(asleep('prod'))).toBe('asleep');
    expect(restOf(waking('prod'))).toBe('waking');
    for (const other of [up('prod'), env('prod', 'off', false, 'stopped'), env('prod', 'bad', false, 'crash'), env('prod', 'unknown', false, 'progressing')])
      expect(restOf(other)).toBeUndefined();
  });

  test('a fault beside it wins: the health says it', () => {
    expect(restOf(env('prod', 'warn', true, 'asleep'))).toBeUndefined();
    expect(restOf(env('prod', 'bad', false, 'waking'))).toBeUndefined();
  });
});

describe('projectRest', () => {
  test('a project sleeps when its prod does, whatever dev is doing', () => {
    expect(projectRest({ health: 'ok', environments: [up('dev'), asleep('prod')] })).toBe('asleep');
    expect(projectRest({ health: 'ok', environments: [asleep('dev'), up('prod')] })).toBeUndefined();
  });

  test('without a prod, when all it has sleeps', () => {
    expect(projectRest({ health: 'ok', environments: [asleep('sandbox'), asleep('dev')] })).toBe('asleep');
    expect(projectRest({ health: 'ok', environments: [asleep('sandbox'), up('dev')] })).toBeUndefined();
    expect(projectRest({ health: 'ok', environments: [] })).toBeUndefined();
  });

  test('it wakes when nothing else about it is undecided', () => {
    expect(projectRest({ health: 'unknown', environments: [asleep('dev'), waking('prod')] })).toBe('waking');
    expect(projectRest({ health: 'unknown', environments: [env('dev', 'unknown', false, 'progressing'), waking('prod')] })).toBeUndefined();
    expect(projectRest({ health: 'unknown', environments: [] })).toBeUndefined();
  });

  test('while only dev wakes, prod decides: it sleeps', () => {
    expect(projectRest({ health: 'unknown', environments: [waking('dev'), asleep('prod')] })).toBe('asleep');
    expect(projectRest({ health: 'unknown', environments: [env('dev', 'unknown', false, 'progressing'), asleep('prod')] })).toBeUndefined();
  });

  test('its own fault is never covered: an alert on a sleeping app stays one', () => {
    for (const health of ['warn', 'bad', 'off'] as const) expect(projectRest({ health, environments: [asleep('prod')] })).toBeUndefined();
  });
});
