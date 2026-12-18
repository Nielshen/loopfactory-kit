import type { Environment, EnvironmentKind } from '@/data/contracts';

const RANK: Record<EnvironmentKind, number> = { sandbox: 0, dev: 1, prod: 2 };

/** Always left to right: sandboxes, dev, prod, whatever order the source sends. */
export function byStage<T extends Pick<Environment, 'kind'>>(environments: readonly T[]): T[] {
  return [...environments].sort((a, b) => RANK[a.kind] - RANK[b.kind]);
}

/** Where a named environment goes in a row or a table: sandboxes, dev, prod, then anything else ("alle"). */
export function stageRank(name: string): number {
  return Object.hasOwn(RANK, name) ? RANK[name as EnvironmentKind] : name.startsWith('sandbox') || name.startsWith('pr-') ? 0 : 3;
}

/** Rows ordered by their environment, the same order as the tiles; ties keep their order. */
export function byEnv<T>(rows: readonly T[], env: (row: T) => string): T[] {
  return [...rows].sort((a, b) => stageRank(env(a)) - stageRank(env(b)));
}
