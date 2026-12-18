import type { Actor, Health } from '@/api/gen';
import { cn } from '@/lib/utils';
import { Badge } from './ui/badge';

/** "ML" for Mara Lindqvist, "DA" for dev-agent: what an avatar shows. */
export function initials(name: string): string {
  const parts = name.split(/[\s-]+/).filter(Boolean);
  return parts
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('');
}

/** A round avatar for people, a rounded square in the agent colours for agents. */
export function Avatar({
  actor,
  size = 'md',
  className,
  labelled = false,
}: {
  actor: Pick<Actor, 'kind' | 'name'>;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  /** Announce it as "Agent dev-agent" or "Mensch Jonas Falk" when it is the only sign of who. */
  labelled?: boolean;
}) {
  const agent = actor.kind === 'agent';
  const label = `${agent ? 'Agent' : 'Mensch'} ${actor.name}`;
  return (
    <span
      title={labelled ? label : actor.name}
      {...(labelled ? { role: 'img', 'aria-label': label } : {})}
      className={cn(
        'inline-flex flex-none items-center justify-center font-bold',
        size === 'sm' && 'size-5 text-[9px]',
        size === 'md' && 'size-7 text-[11px]',
        size === 'lg' && 'size-[34px] text-xs',
        agent ? 'bg-agent-soft text-agent' : 'bg-muted text-foreground',
        agent ? (size === 'sm' ? 'rounded-[5px]' : 'rounded-lg') : 'rounded-full',
        className,
      )}
    >
      {initials(actor.name)}
    </span>
  );
}

/** Who has the ball and what they do: the agent's chip carries the agent colours. */
export function HolderChip({ actor, doing, live = false }: { actor: Actor; doing: string; live?: boolean }) {
  const agent = actor.kind === 'agent';
  return (
    <Badge tone={agent ? 'agent' : 'neutral'} className="pl-0.5" title={`${agent ? 'Agent' : 'Mensch'} ${actor.name} hat den Ball`}>
      <Avatar actor={actor} size="sm" className="bg-card" />
      <span className="sr-only">{actor.name}: </span>
      {doing}
      {live && <span className="lf-live size-[7px] rounded-full bg-agent" aria-label="arbeitet gerade" role="img" />}
    </Badge>
  );
}

/** "Agent" or "Mensch", with the avatar: tells who made a change. */
export function KindBadge({ actor }: { actor: Actor }) {
  const agent = actor.kind === 'agent';
  return (
    <Badge tone={agent ? 'agent' : 'neutral'} className="pl-0.5" title={`${agent ? 'Agent' : 'Mensch'}: ${actor.name}`}>
      <Avatar actor={actor} size="sm" className="bg-card" />
      {agent ? 'Agent' : 'Mensch'}
    </Badge>
  );
}

/** The app's initial on a dark square. */
export function Monogram({ name, size = 'md' }: { name: string; size?: 'xs' | 'md' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex flex-none items-center justify-center bg-foreground font-bold text-card',
        size === 'xs' && 'size-4 rounded-[5px] text-[10px]',
        size === 'md' && 'size-[22px] rounded-[var(--radius-chip)] text-[11px]',
        size === 'lg' && 'size-[34px] rounded-[10px] text-[15px]',
      )}
    >
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

const DOT: Record<Health, string> = {
  ok: 'bg-ok shadow-[0_0_0_3px_var(--ok-soft)]',
  warn: 'bg-warn shadow-[0_0_0_3px_var(--warn-soft)]',
  bad: 'bg-bad shadow-[0_0_0_3px_var(--bad-soft)]',
  off: 'bg-muted-foreground shadow-[0_0_0_3px_var(--muted)]',
  unknown: 'bg-muted-foreground shadow-[0_0_0_3px_var(--muted)]',
};

/** A health in words, for the dot's label. */
export const HEALTH_WORD: Record<Health, string> = { ok: 'gesund', warn: 'auffällig', bad: 'gestört', off: 'aus', unknown: 'unbekannt' };

/** A status dot. Give `label` when the dot is the only sign of the state. */
export function StatusDot({ health, label }: { health: Health; label?: string }) {
  const cls = cn('inline-block size-[9px] flex-none rounded-full', DOT[health]);
  return label === undefined ? (
    <span aria-hidden="true" className={cls} />
  ) : (
    <span role="img" aria-label={label} title={label} className={cls} />
  );
}
