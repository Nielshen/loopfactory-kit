import type { BallItem, Channel } from '@/api/gen';

/** The item concerns the project: one finding across several projects counts for each. */
export function concerns(item: BallItem, projectId: string): boolean {
  return item.projects.includes(projectId);
}

/** "Bei mir" and "Bei anderen", optionally only for one project. */
export function split(items: readonly BallItem[], projectId?: string) {
  const scoped = projectId === undefined ? items : items.filter((item) => concerns(item, projectId));
  return {
    mine: scoped.filter((item) => item.mine),
    others: scoped.filter((item) => !item.mine),
  };
}

/** Something in the channel, or in its project, waits for me. */
export function waitsOnMe(channel: Channel, items: readonly BallItem[]): boolean {
  return items.some(
    (item) => item.mine && (item.anchor?.channel === channel.id || (channel.project !== undefined && concerns(item, channel.project))),
  );
}
