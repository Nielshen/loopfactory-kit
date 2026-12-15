/** Fictitious people and agents for the mock. Every name here is made up. */
import type { Actor } from './contracts';

const human = (id: string, name: string): Actor => ({
  id,
  kind: 'human',
  name,
  initials: name
    .split(' ')
    .map((part) => part.charAt(0))
    .join(''),
});
const agent = (id: string, initials: string, label?: string): Actor =>
  label === undefined ? { id, kind: 'agent', name: id, initials } : { id, kind: 'agent', name: id, initials, label };

export const people = {
  mara: human('mara', 'Mara Lindqvist'),
  jonas: human('jonas', 'Jonas Falk'),
  lea: human('lea', 'Lea Kranz'),
  kai: human('kai', 'Kai Brandt'),
  dev: agent('dev-agent', 'DA'),
  ops: agent('ops-agent', 'OA'),
  review: agent('review-agent', 'RA'),
  renovate: { id: 'renovate', kind: 'agent', name: 'Renovate', initials: 'RV', label: 'Bot' },
  platform: agent('loopfactory', 'LF'),
} as const satisfies Record<string, Actor>;

/** Times relative to `now`, so the mock always looks fresh. */
export function clock(now: number) {
  const MIN = 60_000;
  return {
    ago: (minutes: number) => new Date(now - minutes * MIN).toISOString(),
    inMinutes: (minutes: number) => new Date(now + minutes * MIN).toISOString(),
  };
}
