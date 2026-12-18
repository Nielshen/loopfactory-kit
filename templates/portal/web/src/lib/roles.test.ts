import { describe, expect, test } from 'bun:test';
import { roleLine, ROLE_ORDER, ROLES } from './roles';
import { byEnv, byStage } from './stages';

describe('roles', () => {
  test('every role says in plain words what it may do, in order of rights', () => {
    expect(ROLE_ORDER.map((r) => ROLES[r].label)).toEqual(['Owner', 'Admin', 'Entwickler', 'Lesen', 'Plattform-Admin']);
    for (const r of ROLE_ORDER) expect(ROLES[r].says.length).toBeGreaterThan(10);
  });

  test('the role line names the known roles in that order', () => {
    expect(roleLine({ roles: ['platform-admin', 'owner'] })).toBe('Owner · Plattform-Admin');
    expect(roleLine({ roles: ['lesen'] })).toBe('Lesen');
    expect(roleLine({ roles: [] })).toBe('ohne Rolle');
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
