import type { Environment, Project } from '@/api/gen';

/**
 * An app that scales to zero, at rest: `asleep`, without a replica because
 * nobody asks for it, and `waking`, while a request starts it. Neither is a
 * fault; an app that is switched off (`stopped`) or does not start is
 * neither.
 */
export type Rest = 'asleep' | 'waking';

/** Only with the health that belongs to it: a sleeping app whose sync fails says the fault. */
export function restOf({ health, status }: Pick<Environment, 'health' | 'status'>): Rest | undefined {
  if (status.reason === 'asleep' && status.ready && health === 'ok') return 'asleep';
  if (status.reason === 'waking' && !status.ready && health === 'unknown') return 'waking';
  return undefined;
}

/**
 * A project sleeps when its prod does (all it has, without a prod), also
 * while dev wakes, and wakes when that is all that is undecided about it.
 */
export function projectRest({ health, environments }: Pick<Project, 'health' | 'environments'>): Rest | undefined {
  const prod = environments.filter((e) => e.kind === 'prod');
  const asleep = all('asleep', prod.length > 0 ? prod : environments);
  if (health === 'ok') return asleep;
  if (health !== 'unknown') return undefined;
  const waking = all(
    'waking',
    environments.filter((e) => e.health === 'unknown'),
  );
  return waking && (asleep ?? waking);
}

function all(rest: Rest, environments: readonly Environment[]): Rest | undefined {
  return environments.length > 0 && environments.every((e) => restOf(e) === rest) ? rest : undefined;
}
