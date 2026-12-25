import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { BallItem, Channel as ChannelData, Message, Project, Session } from '@/api/gen';
import { compareSeq } from '@/api/pulse';
import { Icon } from '@/components/icons';
import { useShortcut } from '@/components/shortcuts';
import { Degraded } from '@/components/state/degraded';
import { Empty } from '@/components/state/empty';
import { ErrorState } from '@/components/state/error';
import { Forbidden } from '@/components/state/forbidden';
import { Loading, SkeletonRows } from '@/components/state/skeleton';
import { Stale } from '@/components/state/stale';
import { split } from '@/lib/open';
import { allows, useChannelSync, useMessages, useRetry } from '@/resources';
import { to } from '@/router';
import { t } from '@/text';
import { Composer, useOutbox } from './composer';
import { MineRow, OtherRow, useItemActions, useTriageKeys } from './items';
import { MessageItem, OutgoingItem } from './messages';
import { focusedRow, useFocusKeeper, useRowKeys } from './triage';

/** The slim "N offen hier ▾" strip: Offen, filtered to this channel's project. */
export function OpenHere({ items, projectId, projects }: { items: readonly BallItem[]; projectId: string; projects: readonly Project[] }) {
  const [open, setOpen] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  const keeper = useFocusKeeper(strip);
  const actions = useItemActions(keeper);
  const { mine, others } = split(items, projectId);
  // `r` here is the channel's: it answers the item's message in this channel.
  // `j` and `k` are the channel's too, for its messages; the strip's rows are
  // reached by Tab through their buttons, and e, i, 1 … 9 act on the row in focus.
  useTriageKeys(strip, [...mine, ...others], actions, { reply: false });
  if (mine.length + others.length === 0 && !actions.said) return null;
  const label = mine.length > 0 ? t('chat.here.mine', mine.length) : t('chat.here.others', others.length);
  return (
    <div className="border-b border-border bg-agent-tint">
      <div className="flex min-h-10 flex-wrap items-center gap-2 pl-4 pr-3 text-[13px]">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="jump -ml-1.5 min-h-8 px-1.5 text-[13px] text-agent">
          {mine.length > 0 && <span className="waiting-dot" aria-hidden="true" />}
          {label} {open ? '▴' : '▾'}
        </button>
        {actions.toast}
        <span className="flex-1" />
        <a href={to('chat')} className="jump text-muted-foreground">
          {t('chat.here.all')}
        </a>
      </div>
      <div ref={strip} tabIndex={-1} className="outline-none">
        {open && (
          <div className="flex flex-col gap-0.5 px-3 pb-2.5 pt-1.5">
            {mine.length > 0 && (
              <ul aria-label={t('chat.here.mineList')} className="m-0 flex list-none flex-col gap-0.5 p-0">
                {mine.map((item) => (
                  <MineRow key={item.id} item={item} projects={projects} run={actions.run} compact />
                ))}
              </ul>
            )}
            {others.length > 0 && (
              <>
                <h2 className="m-0 px-2.5 pb-1 pt-1.5 text-xs font-bold text-muted-foreground">{t('chat.here.othersTitle')}</h2>
                <ul aria-label={t('chat.here.othersList')} className="m-0 flex list-none flex-col gap-0.5 p-0">
                  {others.map((item) => (
                    <OtherRow key={item.id} item={item} projects={projects} compact />
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Whether the end of the messages is in the viewport, so the newest one is seen. */
function inView(element: Element | null): boolean {
  return element === null || element.getBoundingClientRect().top <= window.innerHeight;
}

/**
 * New messages that arrived below the viewport: their count and the first
 * of them. A poll never scrolls the page (plan 3.1); this says what came
 * instead, until the end is in view again.
 */
function useFresh(list: readonly Message[] | undefined, me: string, end: RefObject<HTMLElement | null>) {
  const [fresh, setFresh] = useState<{ count: number; first: string } | null>(null);
  const last = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (list === undefined) return;
    const before = last.current;
    last.current = list.at(-1)?.id;
    if (before === undefined || before === last.current) return;
    const at = list.findIndex((m) => m.id === before);
    const added = at < 0 ? [] : list.slice(at + 1).filter((m) => m.author.id !== me);
    const first = added[0];
    if (first === undefined || inView(end.current)) return;
    setFresh((seen) => ({ count: (seen?.count ?? 0) + added.length, first: seen?.first ?? first.id }));
  }, [list, me, end]);
  const showing = fresh !== null;
  useEffect(() => {
    if (!showing) return;
    const seen = () => {
      if (inView(end.current)) setFresh(null);
    };
    window.addEventListener('scroll', seen, { passive: true });
    return () => window.removeEventListener('scroll', seen);
  }, [showing, end]);
  return { fresh, clear: () => setFresh(null) };
}

/**
 * One channel: header, the "offen hier" strip, the messages as a log, the
 * composer. `reply`: the composer starts as an answer to `highlight`
 * (`r` on an Offen item). The unread line stays where the channel's read
 * mark was when it was opened.
 */
export function Channel({
  channel,
  items,
  projects,
  session,
  highlight,
  reply = false,
  prefill,
}: {
  channel: ChannelData;
  /** Offen, when the session has it. */
  items: readonly BallItem[] | undefined;
  projects: readonly Project[];
  session: Session;
  highlight?: string;
  reply?: boolean;
  prefill: string;
}) {
  const messages = useMessages(channel.id);
  const retry = useRetry();
  useChannelSync(channel, messages.data);
  const project = projects.find((p) => p.id === channel.project);
  const readOnly = !allows(session, 'console.chat.send');
  const list = messages.data?.items;
  const me = session.user.id;
  const shown = useMemo(() => (list === undefined ? undefined : new Set(list.map((m) => m.id))), [list]);
  const outbox = useOutbox(channel.id, shown);
  const log = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [replyTo, setReplyTo] = useState<string | undefined>(undefined);
  // `r` on an Offen item: once the page is there, answer in the thread of the item's message.
  const loaded = list !== undefined;
  useEffect(() => {
    if (!reply || highlight === undefined || readOnly || !loaded) return;
    setReplyTo(list?.find((m) => m.id === highlight)?.replyTo ?? highlight);
    // Only when the place changes or the page first arrives (`loaded`), not on every poll.
  }, [reply, highlight, readOnly, loaded]);
  const { fresh, clear } = useFresh(list, me, end);

  // The first message after the read mark of the visit's start; fixed once the page is there.
  const [readAtOpen] = useState(channel.readSeq);
  const unread = useRef<string | null | undefined>(undefined);
  if (unread.current === undefined && list !== undefined) {
    unread.current = readAtOpen === undefined ? null : (list.find((m) => compareSeq(m.seq, readAtOpen) > 0 && m.author.id !== me)?.id ?? null);
  }
  const firstUnread = unread.current ?? undefined;

  useEffect(() => {
    if (highlight === undefined || list === undefined) return;
    const target = document.getElementById(`msg-${highlight}`);
    if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlight, list]);

  const byId = (id: string | undefined) => (id === undefined ? undefined : list?.find((m) => m.id === id));
  const startReply = (id: string) => {
    if (readOnly) return;
    setReplyTo(byId(id)?.replyTo ?? id);
    input.current?.focus();
  };
  useRowKeys(log);
  // A message of mine that the server confirmed is a new element under the same id: the focus goes with it,
  // else `k` just after sending leaves `r` without a row.
  const confirmed = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const id = confirmed.current;
    confirmed.current = undefined;
    if (id !== undefined) document.getElementById(`msg-${id}`)?.focus({ preventScroll: true });
  });
  useShortcut('reply', () => {
    const row = focusedRow(document.body);
    const message = row?.dataset['message'];
    if (message !== undefined) return startReply(message);
    const anchor = items?.find((item) => item.id === row?.dataset['item'])?.anchor;
    if (anchor?.channel === channel.id && anchor.message !== undefined) startReply(anchor.message);
  });

  const pending = outbox.entries.filter((e) => !shown?.has(e.key));
  const author = { id: me, kind: 'human' as const, name: session.user.name };
  const seeFresh = () => {
    const first = fresh === null ? null : document.getElementById(`msg-${fresh.first}`);
    clear();
    first?.focus();
  };

  return (
    <section aria-labelledby="channel-title" className="surface flex min-w-0 flex-col">
      <header className="flex flex-wrap items-center gap-2.5 border-b border-border px-4 py-3">
        <h1 id="channel-title" className="m-0 text-[19px] font-[650]">
          # {channel.name}
        </h1>
        {project && (
          <a href={to(`projekte/${project.id}`)} className="jump" title={t('chat.channel.toProject')}>
            {project.name} ↗
          </a>
        )}
        <Stale snapshot={messages} section="chat" />
      </header>
      {channel.project !== undefined && items !== undefined && <OpenHere items={items} projectId={channel.project} projects={projects} />}
      {list === undefined && messages.state === 'forbidden' ? (
        <Forbidden what={`#${channel.name}`} compact />
      ) : list === undefined && messages.state === 'error' && messages.error !== null ? (
        <ErrorState what={t('chat.channel.history')} error={messages.error} onRetry={() => retry('chat.messages', { params: { id: channel.id } })} compact />
      ) : (
        // Mounted while it loads and after, so that a skeleton once shown stays its 300 ms.
        <Loading loading={list === undefined} label={t('chat.channel.history')} skeleton={<SkeletonRows rows={4} className="p-2" />} className="flex-1">
          {list !== undefined && (
            <Degraded snapshot={messages} section="chat" source={t('chat.channel.source')} className="flex-1">
              {/* Rendered with its content, so a screen reader hears what comes after, not the page as it loads. */}
              <div ref={log} role="log" aria-label={t('chat.channel.log', channel.name)} className="flex-1">
                <ol aria-label={t('chat.channel.messages')} className="m-0 flex list-none flex-col gap-[18px] p-4">
                  {list.length === 0 && pending.length === 0 && (
                    <li>
                      <Empty kind="unused" title={t('chat.channel.emptyTitle')}>
                        {readOnly ? undefined : t('chat.channel.emptyText')}
                      </Empty>
                    </li>
                  )}
                  {list.flatMap((m) => {
                    const item = (
                      <MessageItem
                        key={m.id}
                        message={m}
                        highlighted={m.id === highlight}
                        projectId={channel.project}
                        parent={byId(m.replyTo)}
                        onReply={readOnly ? undefined : startReply}
                      />
                    );
                    if (m.id !== firstUnread) return [item];
                    return [
                      <li key="unread" id="ungelesen" className="flex items-center gap-2 text-xs font-bold text-bad">
                        <span aria-hidden="true" className="h-px flex-1 bg-bad/40" />
                        {t('chat.channel.unread')}
                        <span aria-hidden="true" className="h-px flex-1 bg-bad/40" />
                      </li>,
                      item,
                    ];
                  })}
                  {pending.map((entry) => (
                    <OutgoingItem
                      key={entry.key}
                      entry={entry}
                      author={author}
                      parent={byId(entry.replyTo)}
                      onRetry={() => outbox.retry(entry.key)}
                      onDiscard={() => outbox.discard(entry.key)}
                      onLeave={(focused) => {
                        if (focused) confirmed.current = entry.key;
                      }}
                    />
                  ))}
                </ol>
              </div>
            </Degraded>
          )}
        </Loading>
      )}
      <div ref={end} />
      {/* Of no height, so it moves nothing when it comes (CLS). On a phone it
          stands above the fixed bottom bar (bottom-bar.tsx), which would take its tap. */}
      <div className="sticky bottom-4 z-10 flex h-0 justify-center max-sm:bottom-[calc(72px+env(safe-area-inset-bottom))]">
        {fresh !== null && (
          <button type="button" onClick={seeFresh} className="surface -translate-y-full cursor-pointer rounded-full border-0 px-3.5 py-2 text-sm font-semibold shadow-md">
            {t('chat.channel.fresh', fresh.count)}
          </button>
        )}
      </div>
      {readOnly ? (
        <p className="m-0 flex items-center gap-2 border-t border-border px-4 py-3 text-sm text-muted-foreground">
          <Icon name="lock" size={14} />
          {t('chat.channel.readOnly')}
        </p>
      ) : (
        <Composer
          key={channel.id}
          channel={channel}
          prefill={prefill}
          replyTo={byId(replyTo) ?? replyTo}
          onCancelReply={() => setReplyTo(undefined)}
          onSend={(text, to) => outbox.send(text, to)}
          input={input}
        />
      )}
    </section>
  );
}
