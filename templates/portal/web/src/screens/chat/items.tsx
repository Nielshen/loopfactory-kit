import { useState, type ReactNode } from 'react';
import type { BallItem, OffenAction, Project } from '@/api/gen';
import { Icon } from '@/components/icons';
import { Avatar, HolderChip } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { at } from '@/lib/time';
import { cn } from '@/lib/utils';
import { useOffenAction } from '@/resources';
import { href } from '@/router';
import { de } from '@/text/de';

const VERB: Record<OffenAction, string> = { done: 'Erledigt', ignore: 'Ignoriert', choose: 'Entschieden' };

type Tone = 'neutral' | 'warn' | 'bad' | 'info';

/** The item's kind as a tag: what it is and how urgent. */
export function tagOf(item: BallItem): { text: string; tone: Tone } {
  if (item.reason === 'reopened') return { text: 'wieder offen', tone: 'warn' };
  const source = item.source;
  if (source.type === 'alert') return { text: 'Alarm', tone: source.severity === 'info' ? 'info' : source.severity };
  if (source.type === 'task') return item.reason === 'overdue' ? { text: 'Überfällig', tone: 'warn' } : { text: 'Aufgabe', tone: 'neutral' };
  return { text: 'Erwähnt', tone: 'neutral' };
}

/** Why it is open, in one line: the reason line. */
export function reasonLine(item: BallItem): string {
  const source = item.source;
  if (source.type === 'alert') return `feuert seit ${at(item.at)}${source.env === undefined ? '' : ` · ${source.env}`}`;
  if (source.type === 'task') return `${item.reason === 'overdue' ? 'überfällig seit' : 'fällig'} ${at(source.due)}`;
  return `${item.from?.name ?? 'Jemand'} hat dich erwähnt · ${at(item.at)}`;
}

export function projectNames(item: BallItem, projects: readonly Project[]): string {
  return item.projects.map((id) => projects.find((p) => p.id === id)?.name ?? id).join(', ');
}

export function anchorHref(item: BallItem): string | undefined {
  if (item.anchor === undefined) return undefined;
  const { channel, message } = item.anchor;
  return href(message === undefined ? { name: 'channel', channel } : { name: 'channel', channel, message });
}

export type Run = (item: BallItem, action: OffenAction, choice?: string) => void;

/**
 * Runs an action on an item: it leaves "Offen" at once, a status says what
 * was done, and a failed write brings the item back with the reason.
 */
export function useItemActions(): { run: Run; toast: ReactNode } {
  const act = useOffenAction();
  const [last, setLast] = useState<{ text: string; failed: boolean } | null>(null);
  const run: Run = (item, action, choice) => {
    const label = item.choices.find((c) => c.id === choice)?.label;
    void act(item, action, choice).then((result) => {
      if (result.ok) setLast({ text: `${VERB[action]}${label === undefined ? '' : ` (${label})`}: ${item.title}`, failed: false });
      else setLast({ text: `Nicht gespeichert: ${item.title} · ${de.errors[result.error.code]}`, failed: true });
    });
  };
  const toast =
    last === null ? null : (
      <div role="status" className={cn('rounded-lg px-3 py-1.5 text-[13px] font-semibold', last.failed ? 'bg-bad-soft text-bad' : 'bg-foreground text-card')}>
        {last.text}
      </div>
    );
  return { run, toast };
}

function SourceMark({ item }: { item: BallItem }) {
  if (item.from !== undefined) return <Avatar actor={item.from} size="sm" labelled />;
  const alert = item.source.type === 'alert';
  return (
    <span role="img" aria-label={alert ? 'Alarm' : 'Aufgabe'} className="inline-flex size-5 flex-none items-center justify-center text-muted-foreground">
      <Icon name={alert ? 'alert' : 'key'} size={14} />
    </span>
  );
}

/**
 * One item that waits on me: where it comes from, its kind, the title, why
 * it is open and the quick actions. `compact` is the row inside a channel's
 * "offen hier" strip.
 */
export function MineRow({ item, projects, run, compact = false }: { item: BallItem; projects: readonly Project[]; run: Run; compact?: boolean }) {
  const jump = anchorHref(item);
  const tag = tagOf(item);
  const chips = item.projects.length > 1 ? item.projects.map((id) => projects.find((p) => p.id === id)?.name ?? id) : [];
  return (
    <li className={cn('flex flex-wrap items-center gap-2.5 rounded-xl py-1 pl-2 pr-1.5 hover:bg-muted/60', compact ? 'min-h-12' : 'min-h-[52px]')}>
      <SourceMark item={item} />
      <Badge tone={tag.tone} className="text-[11px]">
        {tag.text}
      </Badge>
      <span className="flex min-w-0 flex-[1_1_200px] flex-col leading-tight">
        <strong className="truncate text-sm font-[650]">{item.title}</strong>
        {!compact && <span className="text-xs text-muted-foreground">{reasonLine(item)}</span>}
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
        {item.actions.includes('choose') &&
          item.choices.map((choice) => (
            <Button key={choice.id} size="sm" variant={choice.recommended ? 'default' : 'secondary'} onClick={() => run(item, 'choose', choice.id)}>
              {choice.label}
            </Button>
          ))}
        {item.actions.includes('done') && (
          <Button size="sm" variant="default" title={item.doneTitle} aria-label={`✓ ${item.doneTitle}`} onClick={() => run(item, 'done')}>
            ✓
          </Button>
        )}
        {item.actions.includes('ignore') && (
          <Button size="sm" variant="ghost" onClick={() => run(item, 'ignore')}>
            Ignorieren
          </Button>
        )}
        {!compact && item.link && (
          <a href={item.link.url} className="jump">
            {item.link.label} ↗
          </a>
        )}
        {jump && (
          <a href={jump} className="jump" title={compact ? 'Zur Nachricht' : 'Zur Nachricht im Kanal'}>
            {compact ? 'Zeigen ↓' : `# ${item.anchor?.channel ?? ''} ↗`}
          </a>
        )}
      </span>
    </li>
  );
}

/** Someone else has the ball: who, and on what. */
export function OtherRow({ item, projects, compact = false }: { item: BallItem; projects: readonly Project[]; compact?: boolean }) {
  const jump = anchorHref(item);
  return (
    <li className={cn('flex items-center gap-2.5 rounded-xl py-0.5 pl-2 pr-1.5', compact ? 'min-h-9' : 'min-h-11')}>
      <Avatar actor={item.holder} size="sm" labelled />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate text-sm font-semibold">{item.title}</span>
        {!compact && <span className="text-xs text-muted-foreground">{projectNames(item, projects)}</span>}
      </span>
      <HolderChip actor={item.holder} doing="dran" />
      {jump && (
        <a href={jump} className="jump" aria-label={`Öffnen: ${item.title}`}>
          ↗
        </a>
      )}
    </li>
  );
}
