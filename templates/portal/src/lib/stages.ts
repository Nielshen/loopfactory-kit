import type { Environment, EnvironmentKind } from '@/data/contracts';

const RANK: Record<EnvironmentKind, number> = { sandbox: 0, dev: 1, prod: 2 };

/** Always left to right: sandboxes, dev, prod, whatever order the source sends. */
export function byStage<T extends Pick<Environment, 'kind'>>(environments: readonly T[]): T[] {
  return [...environments].sort((a, b) => RANK[a.kind] - RANK[b.kind]);
}
