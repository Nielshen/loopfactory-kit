import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROUTES, type RouteKey } from '@/api/routes';

interface SnapshotRoute {
  method: string;
  path: string;
  answer: string;
}

const snapshot: { routes: SnapshotRoute[] } = JSON.parse(
  readFileSync(join(import.meta.dir, '../../../routes.snapshot.json'), 'utf8'),
);

/**
 * Routes of the map that `routes.snapshot.json` does not hold yet. A route
 * that lands in the snapshot must leave this list, so the map and the
 * server are compared again; K22 replaces both with `api/gen/routes.ts`.
 */
const PENDING: RouteKey[] = [
  'auth.logout',
  'intents.create',
  'intents.status',
  'offen',
  'offen.action',
  'offen.undo',
  'secrets.list',
  'secrets.set',
];

/** The answer type of each served route, as the snapshot names it. */
const ANSWER: Partial<Record<RouteKey, string>> = {
  session: 'Session',
  glance: 'Glance',
  projects: 'ProjectList',
  project: 'Project',
  monitoring: 'Monitoring',
  deployments: 'DeploymentPage',
  'chat.channels': 'ChannelList',
  'chat.messages': 'MessagePage',
  'chat.send': 'Message',
  'chat.read': 'ReadCursor',
  pulse: 'Pulse',
};

const entries = Object.entries(ROUTES);
const isRoute = (key: string): key is RouteKey => Object.hasOwn(ROUTES, key);

describe('the route map against routes.snapshot.json', () => {
  const cases: [string, SnapshotRoute][] = snapshot.routes.map((route) => [`${route.method} ${route.path}`, route]);
  test.each(cases)(
    '%s is in the map with its answer type',
    (_, route) => {
      const found = entries.filter(([, spec]) => spec.method === route.method && spec.path === route.path);
      expect(found).toHaveLength(1);
      const key = found[0]?.[0];
      expect(key !== undefined && isRoute(key) ? ANSWER[key] : undefined).toBe(route.answer);
    },
  );

  test('every other route of the map is pending, and no pending one is served', () => {
    const served = new Set(snapshot.routes.map((route) => `${route.method} ${route.path}`));
    const others = entries.filter(([, spec]) => !served.has(`${spec.method} ${spec.path}`)).map(([key]) => key);
    expect(others.sort()).toEqual([...PENDING].sort());
  });

  test('only POST routes are keyed, and no GET is', () => {
    for (const [, spec] of entries) if (spec.keyed) expect(spec.method).toBe('POST');
    expect(entries.filter(([, spec]) => spec.keyed).map(([key]) => key).sort()).toEqual(['chat.send', 'offen.action']);
  });
});
