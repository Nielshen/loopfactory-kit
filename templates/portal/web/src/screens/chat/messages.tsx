import { useState, type ReactNode } from 'react';
import { Icon } from '@/components/icons';
import { Avatar, StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { Actor, Message, Reply, Thread } from '@/data/contracts';
import { useActions } from '@/data/source';
import { at } from '@/lib/time';
import { cn } from '@/lib/utils';
import { JumpTo, ReplyBox, SessionBar, Sources, withMentions } from './parts';
import { ReviewCard } from './review';

type Body<K extends Message['kind']> = Extract<Message, { kind: K }>;

function Quote({ text, highlight }: { text: string; highlight?: string }) {
  const pos = highlight === undefined ? -1 : text.indexOf(highlight);
  return (
    <span className="quote max-w-[560px]">
      {pos < 0 || highlight === undefined ? (
        <code className="font-mono text-xs text-foreground">{text}</code>
      ) : (
        <>
          „{text.slice(0, pos)}
          <mark>{highlight}</mark>
          {text.slice(pos + highlight.length)}“
        </>
      )}
    </span>
  );
}

function ReplyLine({ reply }: { reply: Reply }) {
  return (
    <div className="flex items-start gap-2.5">
      <Avatar actor={reply.author} size="sm" className="mt-0.5" labelled />
      <div>
        <strong className="font-[650]">{reply.author.name}</strong> <span className="text-xs text-muted-foreground">{at(reply.at)}</span>
        <p className="m-0 mt-0.5">{withMentions(reply.text)}</p>
      </div>
    </div>
  );
}

function threadMembers(message: Message, thread: Thread): readonly Actor[] {
  if (thread.session) return thread.session.members;
  const seen = new Map<string, Actor>([[message.author.id, message.author]]);
  for (const r of thread.replies) seen.set(r.author.id, r.author);
  return [...seen.values()];
}

/** Replies open in place, under the message, as one shared session. */
function ThreadBlock({ message, open, onToggle, placeholder }: { message: Message; open: boolean; onToggle: () => void; placeholder: string }) {
  const thread = message.thread;
  if (thread === undefined) return null;
  const n = thread.replies.length;
  return (
    <>
      <span className="flex items-center gap-1">
        <button type="button" aria-expanded={open} onClick={onToggle} className="jump text-muted-foreground">
          {open ? 'Thread einklappen ▴' : `${n} ${n === 1 ? 'Antwort' : 'Antworten'} ▾`}
        </button>
      </span>
      {open && (
        <div role="group" aria-label="Thread" className="flex max-w-[600px] flex-col gap-2.5 rounded-xl bg-background p-2.5 text-sm">
          <SessionBar members={threadMembers(message, thread)} />
          {thread.replies.map((r) => (
            <ReplyLine key={r.id} reply={r} />
          ))}
          <ReplyBox channelId={message.channelId} messageId={message.id} placeholder={placeholder} />
        </div>
      )}
    </>
  );
}

function TextBody({ message }: { message: Body<'text'> }) {
  const [correction, setCorrection] = useState<'none' | 'open' | 'sent'>('none');
  return (
    <>
      <p className="m-0">{withMentions(message.text)}</p>
      {(message.sources || message.correctable) && (
        <span className="flex flex-wrap items-center gap-1.5">
          {message.sources && <Sources sources={message.sources} />}
          {message.correctable && correction === 'none' && (
            <button type="button" className="jump text-muted-foreground" onClick={() => setCorrection('open')}>
              Stimmt nicht? Korrigieren
            </button>
          )}
        </span>
      )}
      {correction === 'open' && (
        <form
          className="flex max-w-[600px] flex-wrap items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            setCorrection('sent');
          }}
        >
          <label className="flex min-h-9 flex-[1_1_260px] items-center rounded-[10px] bg-muted px-2.5">
            <span className="sr-only">Was stimmt nicht?</span>
            <input placeholder="Was stimmt nicht?" className="min-w-0 flex-1 border-0 bg-transparent outline-none" />
          </label>
          <Button size="sm" variant="default" type="submit">
            Senden
          </Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setCorrection('none')}>
            Abbrechen
          </Button>
        </form>
      )}
      {correction === 'sent' && (
        <span role="status" className="flex flex-wrap items-center gap-1.5 text-[13px]">
          <Badge tone="agent" className="text-[11px]">
            Korrektur gemeldet
          </Badge>
          <span className="text-muted-foreground">{message.author.name} prüft Repo und Doc</span>
        </span>
      )}
    </>
  );
}

function CommentBody({ message, onOpenThread }: { message: Body<'comment'>; onOpenThread: () => void }) {
  const { respond } = useActions();
  return (
    <>
      <Quote text={message.quote} {...(message.highlight ? { highlight: message.highlight } : {})} />
      <p className="m-0">{withMentions(message.text)}</p>
      <span className="flex flex-wrap items-center gap-1">
        <JumpTo link={message.link} />
        {message.choices && message.response === undefined && (
          <>
            {message.choices.map((c) => (
              <Button
                key={c.id}
                size="sm"
                variant={c.recommended ? 'default' : 'secondary'}
                onClick={() => void respond(message.id, c.id).then(onOpenThread)}
              >
                {c.label}
              </Button>
            ))}
          </>
        )}
        {message.response !== undefined && (
          <Badge tone="ok" className="text-[11px]">
            ✓ {message.choices?.find((c) => c.id === message.response)?.label ?? message.response}
          </Badge>
        )}
      </span>
    </>
  );
}

/** An ADR as a live card: options, the recommendation, Annehmen / Ablehnen / Kommentieren. */
function AdrCard({ message, onComment }: { message: Body<'adr'>; onComment: () => void }) {
  const { respond } = useActions();
  const decided = message.response;
  const rejected = decided === 'reject';
  const chosen = message.options.find((o) => o.id === decided);
  const recommended = message.options.find((o) => o.recommended) ?? message.options[0];
  return (
    <article aria-label={message.number} className="flex max-w-[600px] flex-col gap-2.5 rounded-[14px] bg-background px-4 py-3.5 outline outline-1 -outline-offset-1 outline-border">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs font-bold">{message.number}</span>
        <Badge tone={rejected ? 'bad' : chosen ? 'ok' : 'warn'}>{rejected ? 'Abgelehnt' : chosen ? 'Angenommen' : 'Vorgeschlagen'}</Badge>
        <span className="flex-1" />
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="lf-live size-1.5 rounded-full bg-ok" aria-hidden="true" />
          live
        </span>
        <JumpTo link={message.link} />
      </div>
      <strong className="text-base font-[650]">{message.title}</strong>
      <div className="grid grid-cols-2 gap-2 text-sm">
        {message.options.map((o) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={o.id === decided}
            onClick={() => void respond(message.id, o.id)}
            className={cn(
              'flex cursor-pointer flex-col gap-0.5 rounded-[10px] border-0 bg-card px-3 py-2.5 text-left',
              o.id === decided && 'shadow-[var(--shadow-selected)]',
            )}
          >
            <span className="flex flex-wrap items-center gap-1.5 font-[650]">
              {o.label}
              {o.recommended && (
                <Badge tone="agent" className="text-[10px]">
                  Empfehlung
                </Badge>
              )}
            </span>
            <span className="text-[13px] text-muted-foreground">{o.detail}</span>
          </button>
        ))}
      </div>
      {decided === undefined && recommended && (
        <span className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="default" title={`${recommended.label} annehmen`} onClick={() => void respond(message.id, recommended.id)}>
            Annehmen
          </Button>
          <Button size="sm" className="bg-card" onClick={() => void respond(message.id, 'reject')}>
            Ablehnen
          </Button>
          <Button size="sm" variant="ghost" onClick={onComment}>
            Kommentieren
          </Button>
        </span>
      )}
      {decided !== undefined && (
        <span role="status" className={cn('flex flex-wrap items-center gap-2 rounded-[10px] py-1.5 pl-2.5 pr-1.5 text-sm font-[650]', rejected ? 'text-muted-foreground' : 'bg-agent-soft text-agent')}>
          <span>{rejected ? `Abgelehnt · ${message.author.name} schreibt eine Variante` : `Angenommen · ${chosen?.label ?? decided} · Agent öffnet PR`}</span>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" className="text-inherit" onClick={() => void respond(message.id, null)}>
            Rückgängig
          </Button>
        </span>
      )}
    </article>
  );
}

const SEVERITY = { warn: { ground: 'bg-warn-soft', ink: 'text-warn', dot: 'warn' }, bad: { ground: 'bg-bad-soft', ink: 'text-bad', dot: 'bad' } } as const;

/** A compact card that unfolds: alerts and security findings, with → Issue and Ignorieren. */
function FoldCard({
  message,
  label,
  severity,
  title,
  side,
  children,
  defaultOpen = false,
}: {
  message: Message;
  label: string;
  severity: 'warn' | 'bad';
  title: ReactNode;
  side: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const { respond } = useActions();
  const [open, setOpen] = useState(defaultOpen);
  const tone = SEVERITY[severity];
  const handled = message.response;
  return (
    <article aria-label={label} className={cn('flex max-w-[600px] flex-col rounded-xl', tone.ground)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 text-left text-sm"
      >
        <StatusDot health={tone.dot} />
        <strong className={cn('flex-1 font-[650]', tone.ink)}>{title}</strong>
        {handled === 'issue' && <Badge tone="ok">Issue angelegt</Badge>}
        {handled === 'ignore' && <Badge>ignoriert</Badge>}
        {side}
        <span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-2.5 px-3 pb-3 text-[13px]">
          {children}
          <span className="flex flex-wrap items-center gap-1.5">
            {handled === undefined ? (
              <>
                <Button size="sm" className="bg-card" onClick={() => void respond(message.id, 'issue')}>
                  → Issue
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void respond(message.id, 'ignore')}>
                  Ignorieren
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => void respond(message.id, null)}>
                Rückgängig
              </Button>
            )}
          </span>
        </div>
      )}
    </article>
  );
}

function Spark({ series, severity }: { series: readonly number[]; severity: 'warn' | 'bad' }) {
  return (
    <div aria-hidden="true" className="flex h-8 items-end gap-[3px]">
      {series.map((v, i) => (
        <span key={i} className={cn('flex-1 rounded-[2px]', v > 0.45 ? (severity === 'bad' ? 'bg-bad' : 'bg-warn') : 'bg-card')} style={{ height: `${Math.round(v * 100)}%` }} />
      ))}
    </div>
  );
}

function TranscriptCard({ message }: { message: Body<'transcript'> }) {
  const { respond } = useActions();
  return (
    <article aria-label="Anruf-Transkript" className="surface-agent flex max-w-[600px] flex-col gap-2.5 rounded-[14px] px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Icon name="phone" size={15} />
        <strong className="font-[650]">{message.title}</strong>
        <span className="text-xs text-muted-foreground">{message.meta}</span>
        <span className="flex-1" />
        <JumpTo link={message.link} />
      </div>
      {message.suggestions.map((s) => (
        <div key={s.id} className="flex min-h-11 flex-wrap items-center gap-2.5 rounded-[10px] bg-card py-1 pl-3 pr-1.5 text-sm">
          <span className="min-w-0 flex-1 font-semibold">{s.text}</span>
          {s.response === undefined ? (
            <Button size="sm" variant="default" title={`In den Thread von ${s.target.label}`} onClick={() => void respond(s.id, 'taken')}>
              {s.action}
            </Button>
          ) : (
            <>
              <a className="jump" href={`#/chat/${s.target.channelId}?m=${s.target.messageId ?? ''}`}>
                ✓ im Thread {s.target.label} ↗
              </a>
              <Button size="sm" variant="ghost" onClick={() => void respond(s.id, null)}>
                Rückgängig
              </Button>
            </>
          )}
        </div>
      ))}
    </article>
  );
}

/** The message's header: who, Agent or not, when, from where. */
function Byline({ message }: { message: Message }) {
  const agent = message.author.kind === 'agent';
  const onBehalf = message.kind === 'text' ? message.onBehalfOf : undefined;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-sm">
      <strong className="font-[650]">{message.author.name}</strong>
      {agent && (
        <Badge tone="agent" className="text-[11px]">
          {message.author.label ?? 'Agent'}
        </Badge>
      )}
      <span className="text-xs text-muted-foreground">
        {at(message.at)}
        {message.context ? ` · ${message.context}` : ''}
        {onBehalf ? ` · für ${onBehalf.name}` : ''}
      </span>
      {message.kind === 'text' && message.aiAssisted && (
        <span className="text-[11px] font-semibold text-muted-foreground" title="Entwurf weitgehend unverändert gesendet">
          ✨ mit KI-Hilfe
        </span>
      )}
    </div>
  );
}

function EventLine({ message }: { message: Body<'event'> }) {
  return (
    <div className="event-line">
      <Avatar actor={message.author} size="sm" labelled />
      <strong className="font-[650]">{message.title}</strong>
      {message.sha && <span className="font-mono text-xs text-muted-foreground">{message.sha}</span>}
      {message.text && <span>{message.text}</span>}
      {message.tags?.map((t) => (
        <Badge key={t.text} tone={t.tone} className="text-[11px]">
          {t.text}
        </Badge>
      ))}
      <span className="flex-1" />
      <span className="text-xs text-muted-foreground">{at(message.at)}</span>
      {message.link && <JumpTo link={message.link} />}
    </div>
  );
}

/** One message in a channel, by its kind; threads open in place. */
export function MessageItem({ message, highlighted = false }: { message: Message; highlighted?: boolean }) {
  const [threadOpen, setThreadOpen] = useState(false);
  const openThread = () => setThreadOpen(true);
  if (message.kind === 'event') {
    return (
      <li id={`msg-${message.id}`} className={cn('rounded-[10px]', highlighted && 'shadow-[var(--shadow-selected)]')}>
        <EventLine message={message} />
      </li>
    );
  }
  return (
    <li
      id={`msg-${message.id}`}
      className={cn('-mx-2.5 -my-2 flex items-start gap-2.5 rounded-[14px] px-2.5 py-2 transition-shadow', highlighted && 'shadow-[var(--shadow-selected)]')}
    >
      <Avatar actor={message.author} size="lg" labelled />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Byline message={message} />
        {message.kind === 'text' && <TextBody message={message} />}
        {message.kind === 'comment' && <CommentBody message={message} onOpenThread={openThread} />}
        {message.kind === 'adr' && <AdrCard message={message} onComment={openThread} />}
        {message.kind === 'alert' && (
          <FoldCard
            message={message}
            label="Alarm"
            severity={message.severity}
            title={message.title}
            side={<span className="text-xs text-muted-foreground">{message.env}</span>}
            defaultOpen={message.severity === 'bad'}
          >
            {message.series && <Spark series={message.series} severity={message.severity} />}
            <span>{message.detail}</span>
            <span>
              <JumpTo link={message.link} />
            </span>
          </FoldCard>
        )}
        {message.kind === 'security' && (
          <FoldCard
            message={message}
            label="Sicherheitsbefund"
            severity={message.severity}
            title={
              <span className="inline-flex items-center gap-1.5">
                <Icon name="shield" size={15} />
                {message.title}
              </span>
            }
            side={
              <Badge tone={message.state.tone} className="text-[11px]">
                {message.state.text}
              </Badge>
            }
          >
            <span>
              {message.finding}
              {message.also.length > 0 ? ` · auch ${message.also.join(', ')}` : ''}
            </span>
            <span>
              <JumpTo link={message.link} />
            </span>
          </FoldCard>
        )}
        {message.kind === 'review' && <ReviewCard message={message} />}
        {message.kind === 'transcript' && <TranscriptCard message={message} />}
        {message.kind !== 'review' && (
          <ThreadBlock
            message={message}
            open={threadOpen}
            onToggle={() => setThreadOpen(!threadOpen)}
            placeholder={message.kind === 'comment' && message.on === 'doc' ? 'Antworten · erscheint auch am Rand im Doc' : 'Antworten'}
          />
        )}
      </div>
    </li>
  );
}
