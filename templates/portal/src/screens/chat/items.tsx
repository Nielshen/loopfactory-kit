import { useState, type ReactNode } from 'react';
import { Avatar, HolderChip } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { BallAction, BallItem, Project } from '@/data/contracts';
import { useActions } from '@/data/source';
import { cn } from '@/lib/utils';
import { to } from '@/router';

const VERB: Record<BallAction, string> = { done: 'Erledigt', issue: 'Issue angelegt', ignore: 'Ignoriert', choose: 'Entschieden' };

export function projectNames(item: BallItem, projects: readonly Project[]): string {
  return item.projectIds.map((id) => projects.find((p) => p.id === id)?.name ?? id).join(', ');
}

export function anchorHref(item: BallItem, extra: Record<string, string> = {}): string | undefined {
  if (item.anchor === undefined) return undefined;
  const query: Record<string, string> = item.anchor.messageId ? { m: item.anchor.messageId, ...extra } : extra;
  return to(`chat/${item.anchor.channelId}`, query);
}

/**
 * Runs an action on an item; the item leaves "Offen" and a toast offers to
 * undo it. Returns the runner and the toast to render.
 */
export function useItemActions(): { run: (item: BallItem, action: BallAction, choice?: string) => void; toast: ReactNode } {
  const { act, reopen } = useActions();
  const [last, setLast] = useState<{ item: BallItem; action: BallAction; label?: string } | null>(null);
  const run = (item: BallItem, action: BallAction, choice?: string) => {
    const label = item.choices?.find((c) => c.id === choice)?.label;
    void act(item.id, action, choice).then(() => setLast(label === undefined ? { item, action } : { item, action, label }));
  };
  const toast =
    last === null ? null : (
      <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg bg-foreground px-3 py-1.5 text-[13px] font-semibold text-card">
        <span>
          {VERB[last.action]}
          {last.label ? ` (${last.label})` : ''}: {last.item.title}
        </span>
        <button
          type="button"
          className="cursor-pointer rounded-md border-0 bg-transparent px-1.5 py-1 font-bold text-card underline"
          onClick={() => void reopen(last.item.id).then(() => setLast(null))}
        >
          Rückgängig
        </button>
      </div>
    );
  return { run, toast };
}

/**
 * One item that waits on me: who passed it, its kind, the title and the
 * quick actions. `compact` is the row inside a channel's "offen hier" strip.
 */
export function MineRow({
  item,
  projects,
  run,
  compact = false,
}: {
  item: BallItem;
  projects: readonly Project[];
  run: (item: BallItem, action: BallAction, choice?: string) => void;
  compact?: boolean;
}) {
  const jump = anchorHref(item);
  const chips = item.projectIds.length > 1 ? item.projectIds.map((id) => projects.find((p) => p.id === id)?.name ?? id) : [];
  return (
    <li className={cn('flex flex-wrap items-center gap-2.5 rounded-xl py-1 pl-2 pr-1.5 hover:bg-muted/60', compact ? 'min-h-12' : 'min-h-[52px]')}>
      <Avatar actor={item.from} size="sm" labelled />
      <Badge tone={item.tag.tone} className="text-[11px]">
        {item.tag.text}
      </Badge>
      <span className="flex min-w-0 flex-[1_1_200px] flex-col leading-tight">
        <strong className="truncate text-sm font-[650]">{item.title}</strong>
        {!compact && <span className="text-xs text-muted-foreground">{item.meta}</span>}
        {!compact && chips.length > 0 && (
          <span className="flex flex-wrap gap-1 pt-1" aria-label="Betroffene Projekte">
            {chips.map((name) => (
              <Badge key={name} tone="line" className="text-[11px]">
                {name}
              </Badge>
            ))}
          </span>
        )}
      </span>
      <span className="flex flex-wrap items-center gap-1">
        {item.choices?.map((choice) => (
          <Button
            key={choice.id}
            size="sm"
            variant={choice.recommended ? 'default' : 'secondary'}
            title={choice.title}
            onClick={() => run(item, 'choose', choice.id)}
          >
            {choice.label}
          </Button>
        ))}
        {item.actions.map((action) => {
          if (action === 'done')
            return (
              <Button key={action} size="sm" variant="default" title={item.doneTitle ?? 'Erledigt'} aria-label={`✓ ${item.doneTitle ?? 'Erledigt'}`} onClick={() => run(item, 'done')}>
                ✓
              </Button>
            );
          if (action === 'draft')
            return (
              <Button key={action} size="sm" title="Entwurf, nur für dich" asChild>
                <a href={anchorHref(item, { entwurf: '1' }) ?? to('chat')}>✨ Entwurf</a>
              </Button>
            );
          if (action === 'issue')
            return (
              <Button key={action} size="sm" onClick={() => run(item, 'issue')}>
                → Issue
              </Button>
            );
          return (
            <Button key={action} size="sm" variant="ghost" onClick={() => run(item, 'ignore')}>
              Ignorieren
            </Button>
          );
        })}
        {!compact && item.link && (
          <a href={item.link.url} title={item.link.title} className="jump">
            {item.link.label} ↗
          </a>
        )}
        {jump && (
          <a href={jump} className="jump" title={compact ? 'Zur Nachricht' : 'Zur Nachricht im Kanal'}>
            {compact ? 'Zeigen ↓' : `# ${item.anchor?.channelId} ↗`}
          </a>
        )}
      </span>
    </li>
  );
}

/** Someone else has the ball: who, what they do, live while they work. */
export function OtherRow({ item, projects, compact = false }: { item: BallItem; projects: readonly Project[]; compact?: boolean }) {
  const jump = anchorHref(item);
  return (
    <li className={cn('flex items-center gap-2.5 rounded-xl py-0.5 pl-2 pr-1.5', compact ? 'min-h-9' : 'min-h-11')}>
      <Avatar actor={item.holder} size="sm" labelled />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate text-sm font-semibold">{item.title}</span>
        {!compact && <span className="text-xs text-muted-foreground">{projectNames(item, projects)}</span>}
      </span>
      <HolderChip actor={item.holder} doing={item.doing ?? 'dran'} live={item.live ?? false} />
      {jump && (
        <a href={jump} className="jump" aria-label={`Öffnen: ${item.title}`}>
          ↗
        </a>
      )}
    </li>
  );
}
