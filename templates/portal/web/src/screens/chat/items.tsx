import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { Result } from '@/api/client';
import type { BallItem, OffenAction, OffenActionAccepted, Project } from '@/api/gen';
import { Icon } from '@/components/icons';
import { useShortcut, useShortcutSettings } from '@/components/shortcuts';
import { Avatar, HolderChip } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { at } from '@/lib/time';
import { cn } from '@/lib/utils';
import { useOffenAction, useOffenUndo } from '@/resources';
import { href, navigate } from '@/router';
import { t } from '@/text';
import { focusedItem, type FocusKeeper } from './triage';

type Tone = 'neutral' | 'warn' | 'bad' | 'info';

/** The item's kind as a tag: what it is and how urgent. */
export function tagOf(item: BallItem): { text: string; tone: Tone } {
  if (item.reason === 'reopened') return { text: t('chat.item.reopened'), tone: 'warn' };
  const source = item.source;
  if (source.type === 'alert') return { text: t('chat.item.alert'), tone: source.severity === 'info' ? 'info' : source.severity };
  if (source.type === 'task') return item.reason === 'overdue' ? { text: t('chat.item.overdue'), tone: 'warn' } : { text: t('chat.item.task'), tone: 'neutral' };
  return { text: t('chat.item.mentioned'), tone: 'neutral' };
}

/** Why it is open, in one line: the reason line. */
export function reasonLine(item: BallItem): string {
  const source = item.source;
  if (source.type === 'alert') return t('chat.item.firing', at(item.at), source.env);
  if (source.type === 'task') return item.reason === 'overdue' ? t('chat.item.overdueSince', at(source.due)) : t('chat.item.due', at(source.due));
  return t('chat.item.mention', item.from?.name, item.mine ? undefined : item.holder.name, at(item.at));
}

/** The reason line, and what ✓ does where the row offers it. */
function whyLine(item: BallItem): string {
  return item.mine && item.actions.includes('done') ? `${reasonLine(item)} · ✓ ${item.doneTitle}` : reasonLine(item);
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

/** What `useItemActions` gives a list. */
export interface ItemActions {
  readonly run: Run;
  /** Rückgängig on the last action of this list that has not been taken back. */
  readonly undo: () => void;
  /** The status line, with Rückgängig while there is something to take back. */
  readonly toast: ReactNode;
  /** Whether the status line says something. */
  readonly said: boolean;
}

interface Taken {
  readonly item: BallItem;
  readonly pending: Promise<Result<OffenActionAccepted>>;
}

/** How many actions `z` can take back, newest first. */
const UNDO_DEPTH = 20;

/**
 * Runs actions on items: the item leaves "Offen" at once, the status says
 * what was done and offers Rückgängig, and a failed write brings the item
 * back with the reason. Rückgängig waits for the action's id if its write
 * is still on its way, so `e` then `z` in a hurry still takes it back.
 * `keeper` keeps the focus in the list as rows leave and return.
 */
export function useItemActions(keeper?: FocusKeeper): ItemActions {
  const act = useOffenAction();
  const takeBack = useOffenUndo();
  const [last, setLast] = useState<{ text: string; failed: boolean } | null>(null);
  const [undoable, setUndoable] = useState(0);
  const taken = useRef<Taken[]>([]);
  const { enabled } = useShortcutSettings();
  const drop = (entry: Taken) => {
    taken.current = taken.current.filter((other) => other !== entry);
    setUndoable(taken.current.length);
  };
  const run: Run = (item, action, choice) => {
    if (!item.mine || !item.actions.includes(action)) return;
    if (action === 'choose' && !item.choices.some((c) => c.id === choice)) return;
    const label = item.choices.find((c) => c.id === choice)?.label;
    keeper?.leaving(item.id);
    const entry: Taken = { item, pending: act(item, action, choice) };
    taken.current = [...taken.current, entry].slice(-UNDO_DEPTH);
    setUndoable(taken.current.length);
    setLast({ text: t(`chat.item.taken.${action}`, item.title, label), failed: false });
    void entry.pending.then((result) => {
      if (result.ok) return;
      drop(entry);
      keeper?.forget();
      setLast({ text: t('chat.item.notSaved', item.title, t(`errors.${result.error.code}`)), failed: true });
    });
  };
  const undo = () => {
    const entry = taken.current.at(-1);
    if (entry === undefined) return;
    drop(entry);
    const { item } = entry;
    keeper?.returning(item.id);
    setLast({ text: t('chat.item.undone', item.title), failed: false });
    void entry.pending.then(async (result) => {
      // A failed action has already put the item back and said so.
      if (!result.ok) return;
      const back = await takeBack(item, result.value.actionId);
      if (back.ok) return;
      keeper?.forget();
      setLast({ text: t('chat.item.notUndone', item.title, t(`errors.${back.error.code}`)), failed: true });
    });
  };
  const toast = (
    <span className="flex flex-wrap items-center gap-1.5">
      <span
        role="status"
        className={cn(last === null ? 'sr-only' : 'rounded-lg px-3 py-1.5 text-[13px] font-semibold', last?.failed ? 'bg-bad-soft text-bad' : last !== null && 'bg-foreground text-card')}
      >
        {last?.text}
      </span>
      {undoable > 0 && last?.failed !== true && (
        <Button size="sm" variant="ghost" {...(enabled ? { 'aria-keyshortcuts': 'z' } : {})} onClick={undo}>
          {t('chat.item.undo')}
        </Button>
      )}
    </span>
  );
  return { run, undo, toast, said: last !== null };
}

/**
 * The triage keys on the items of `root` (plan 3.3): `e` ✓, `i`
 * Ignorieren, `1` … `9` a quick answer, `z` Rückgängig, `r` the reply in
 * the item's thread, each on the item whose row holds the focus.
 */
export function useTriageKeys(
  root: RefObject<HTMLElement | null>,
  items: readonly BallItem[],
  actions: ItemActions,
  options: { active?: boolean; reply?: boolean } = {},
): void {
  const active = options.active ?? true;
  const focused = () => {
    const id = focusedItem(root.current);
    return items.find((item) => item.id === id);
  };
  useShortcut('done', () => {
    const item = focused();
    if (item !== undefined) actions.run(item, 'done');
  }, active);
  useShortcut('ignore', () => {
    const item = focused();
    if (item !== undefined) actions.run(item, 'ignore');
  }, active);
  useShortcut('answer', (key) => {
    const item = focused();
    const choice = item?.choices[Number(key) - 1];
    if (item !== undefined && choice !== undefined) actions.run(item, 'choose', choice.id);
  }, active);
  useShortcut('undo', () => actions.undo(), active);
  useShortcut('reply', () => {
    const item = focused();
    const jump = item === undefined ? undefined : replyHref(item);
    if (jump !== undefined) navigate(jump);
  }, active && (options.reply ?? true));
}

/** The item's message with the composer set to answer it in its thread. */
export function replyHref(item: BallItem): string | undefined {
  const anchor = item.anchor;
  if (anchor?.message === undefined) return undefined;
  return href({ name: 'channel', channel: anchor.channel, message: anchor.message }, { antwort: '1' });
}

/** Enter on a row (not on a button in it) opens where the item lives. */
function openOnEnter(target: string | undefined) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Enter' || event.target !== event.currentTarget || target === undefined) return;
    event.preventDefault();
    navigate(target);
  };
}

function SourceMark({ item }: { item: BallItem }) {
  if (item.from !== undefined) return <Avatar actor={item.from} size="sm" labelled />;
  const alert = item.source.type === 'alert';
  return (
    <span role="img" aria-label={alert ? t('chat.item.alert') : t('chat.item.task')} className="inline-flex size-5 flex-none items-center justify-center text-muted-foreground">
      <Icon name={alert ? 'alert' : 'key'} size={14} />
    </span>
  );
}

const ROW = 'rounded-xl outline-offset-[-2px] hover:bg-muted/60 focus-visible:bg-muted/60';

/**
 * One item that waits on me: where it comes from, its kind, the title, why
 * it is open and what ✓ does, and the quick actions. `compact` is the row
 * inside a channel's "offen hier" strip. The row takes the focus for the
 * triage keys; Enter on it opens the item's place.
 */
export function MineRow({ item, projects, run, compact = false }: { item: BallItem; projects: readonly Project[]; run: Run; compact?: boolean }) {
  const jump = anchorHref(item);
  const tag = tagOf(item);
  const chips = item.projects.length > 1 ? item.projects.map((id) => projects.find((p) => p.id === id)?.name ?? id) : [];
  // Named to assistive technology only while single keys are on.
  const { enabled } = useShortcutSettings();
  const keyed = (key: string) => (enabled ? { 'aria-keyshortcuts': key } : {});
  return (
    <li
      data-row=""
      data-item={item.id}
      tabIndex={-1}
      onKeyDown={openOnEnter(jump)}
      className={cn('flex flex-wrap items-center gap-2.5 py-1 pl-2 pr-1.5', ROW, compact ? 'min-h-12' : 'min-h-[52px]')}
    >
      <SourceMark item={item} />
      <Badge tone={tag.tone} className="text-[11px]">
        {tag.text}
      </Badge>
      <span className="flex min-w-0 flex-[1_1_200px] flex-col leading-tight">
        <strong className="truncate text-sm font-[650]">{item.title}</strong>
        <span className="text-xs text-muted-foreground">{whyLine(item)}</span>
        {!compact && chips.length > 0 && (
          <span className="flex flex-wrap gap-1 pt-1" aria-label={t('chat.item.affected')}>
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
          item.choices.map((choice, index) => (
            <Button
              key={choice.id}
              size="sm"
              variant={choice.recommended ? 'default' : 'secondary'}
              {...(index < 9 ? keyed(String(index + 1)) : {})}
              onClick={() => run(item, 'choose', choice.id)}
            >
              {enabled && index < 9 && (
                <kbd aria-hidden="true" className="hidden font-mono text-[11px] opacity-70 md:inline">
                  {index + 1}
                </kbd>
              )}
              {choice.label}
            </Button>
          ))}
        {item.actions.includes('done') && (
          <Button size="sm" variant="default" title={item.doneTitle} aria-label={`✓ ${item.doneTitle}`} {...keyed('e')} onClick={() => run(item, 'done')}>
            ✓
          </Button>
        )}
        {item.actions.includes('ignore') && (
          <Button size="sm" variant="ghost" {...keyed('i')} onClick={() => run(item, 'ignore')}>
            {t('chat.item.ignore')}
          </Button>
        )}
        {!compact && item.link && (
          <a href={item.link.url} className="jump">
            {item.link.label} ↗
          </a>
        )}
        {jump && (
          <a href={jump} className="jump" title={compact ? t('chat.item.toMessage') : t('chat.item.toMessageInChannel')}>
            {compact ? t('chat.item.show') : `# ${item.anchor?.channel ?? ''} ↗`}
          </a>
        )}
      </span>
    </li>
  );
}

/** Someone else has the ball: who, on what, and why. */
export function OtherRow({ item, projects, compact = false }: { item: BallItem; projects: readonly Project[]; compact?: boolean }) {
  const jump = anchorHref(item);
  const where = projectNames(item, projects);
  return (
    <li
      data-row=""
      data-item={item.id}
      tabIndex={-1}
      onKeyDown={openOnEnter(jump)}
      className={cn('flex items-center gap-2.5 py-0.5 pl-2 pr-1.5', ROW, compact ? 'min-h-9' : 'min-h-11')}
    >
      <Avatar actor={item.holder} size="sm" labelled />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate text-sm font-semibold">{item.title}</span>
        <span className="text-xs text-muted-foreground">{compact || where === '' ? reasonLine(item) : `${where} · ${reasonLine(item)}`}</span>
      </span>
      <HolderChip actor={item.holder} doing={t('chat.item.onIt')} />
      {jump && (
        <a href={jump} className="jump" aria-label={t('chat.item.open', item.title)}>
          ↗
        </a>
      )}
    </li>
  );
}
