import { describe, expect, test } from 'bun:test';
import type { Role } from '@/data/contracts';
import { mockSession } from '@/data/mock';
import { can, roleLine, ROLE_ORDER, ROLES, type Capability } from './roles';
import { byEnv, byStage } from './stages';

const ALL: readonly Capability[] = ['platform.full', 'costs.view', 'secrets.view', 'team.view', 'team.manage', 'deploy', 'write', 'audit.export', 'modules.manage'];
const allowed = (user: 'mara' | 'jonas' | 'lea') => ALL.filter((c) => can(mockSession(user), c));

describe('roles', () => {
  test('an owner who runs the platform may see everything', () => {
    expect(allowed('mara')).toEqual([...ALL]);
  });

  test('a developer builds and sees secrets, but no costs, no team changes, no platform insides', () => {
    expect(allowed('jonas')).toEqual(['secrets.view', 'team.view', 'deploy', 'write']);
  });

  test('a reader sees who has access and nothing that changes anything', () => {
    expect(allowed('lea')).toEqual(['team.view']);
  });

  test('a role the console does not know grants nothing and does not break', () => {
    const odd = { ...mockSession('lea'), roles: ['gast'] as unknown as readonly Role[] };
    for (const c of ALL) expect(can(odd, c)).toBe(false);
    expect(roleLine(odd)).toBe('ohne Rolle');
  });

  test('without a session nothing is allowed', () => {
    for (const c of ALL) expect(can(undefined, c)).toBe(false);
  });

  test('every role says in plain words what it may do, in order of rights', () => {
    expect(ROLE_ORDER.map((r) => ROLES[r].label)).toEqual(['Owner', 'Admin', 'Entwickler', 'Lesen']);
    for (const r of ROLE_ORDER) expect(ROLES[r].says.length).toBeGreaterThan(10);
    expect(roleLine(mockSession('mara'))).toBe('Owner · Plattform-Admin');
    expect(roleLine(mockSession('lea'))).toBe('Lesen');
  });
});

describe('environment order', () => {
  test('sandboxes, dev, prod, whatever order comes in', () => {
    expect(byStage([{ kind: 'prod' }, { kind: 'dev' }, { kind: 'sandbox' }]).map((e) => e.kind)).toEqual(['sandbox', 'dev', 'prod']);
  });

  test('table rows by environment name, unknown ones last, ties keep their order', () => {
    const rows = ['prod', 'alle', 'dev', 'prod', 'sandbox'].map((env, i) => ({ env, i }));
    expect(byEnv([{ env: 'constructor' }, { env: 'dev' }], (r) => r.env).map((r) => r.env)).toEqual(['dev', 'constructor']);
    expect(byEnv(rows, (r) => r.env).map((r) => `${r.env}${r.i}`)).toEqual(['sandbox4', 'dev2', 'prod0', 'prod3', 'alle1']);
  });
});
