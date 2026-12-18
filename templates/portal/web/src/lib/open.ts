import type { Actor, BallItem, Channel } from '@/data/contracts';

/** The item concerns the project: one finding across several projects counts for each. */
export function concerns(item: BallItem, projectId: string): boolean {
  return item.projectIds.includes(projectId);
}

/** "Bei mir" and "Bei anderen", optionally only for one project. */
export function split(items: readonly BallItem[], me: Actor, projectId?: string) {
  const scoped = projectId === undefined ? items : items.filter((item) => concerns(item, projectId));
  return {
    mine: scoped.filter((item) => item.holder.id === me.id),
    others: scoped.filter((item) => item.holder.id !== me.id),
  };
}

/** The channel's project has something waiting for me. */
export function waitsOnMe(channel: Channel, items: readonly BallItem[], me: Actor): boolean {
  return channel.projectId !== undefined && split(items, me, channel.projectId).mine.length > 0;
}
