import { useState } from 'react';
import { Icon } from '@/components/icons';
import { Avatar } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { Message, ReviewComment } from '@/data/contracts';
import { useActions } from '@/data/source';
import { at } from '@/lib/time';
import { ReplyBox, SessionBar, withMentions } from './parts';

type Review = Extract<Message, { kind: 'review' }>;

function stateOf(c: ReviewComment): { text: string; tone: 'ok' | 'warn' | 'agent' | 'neutral' } {
  if (c.response === 'take') return { text: 'übernommen', tone: 'agent' };
  if (c.response === 'drop') return { text: 'verworfen', tone: 'neutral' };
  if (c.state === 'fixed') return { text: '✓ behoben', tone: 'ok' };
  if (c.state === 'dropped') return { text: 'verworfen', tone: 'neutral' };
  return { text: 'offen', tone: 'warn' };
}

function Remark({ comment, n, total, author }: { comment: ReviewComment; n: number; total: number; author: Review['author'] }) {
  const { respond } = useActions();
  const state = stateOf(comment);
  const open = comment.state === 'open' && comment.response === undefined;
  return (
    <div
      role="group"
      aria-label={`Anmerkung ${n} von ${total}`}
      className={`flex flex-col gap-1.5 rounded-xl bg-card px-3 py-2.5 ${open ? 'shadow-[0_0_0_1.5px_var(--warn)]' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Avatar actor={author} size="sm" />
        <strong className="font-[650]">{author.name}</strong>
        <span className="text-xs text-muted-foreground">
          {n} / {total}
        </span>
        <span className="flex-1" />
        <Badge tone={state.tone} className="text-[11px]">
          {state.text}
        </Badge>
      </div>
      <span className="quote">
        <code className="font-mono text-xs text-foreground">{comment.location}</code> · <code className="font-mono text-xs text-foreground">{comment.code}</code>
      </span>
      <span>{comment.text}</span>
      {comment.replies.map((r) => (
        <div key={r.id} className="flex items-start gap-2.5 pl-1">
          <Avatar actor={r.author} size="sm" className="mt-0.5" labelled />
          <div>
            <strong className="font-[650]">{r.author.name}</strong> <span className="text-xs text-muted-foreground">{at(r.at)}</span>
            <p className="m-0 mt-0.5">{withMentions(r.text)}</p>
          </div>
        </div>
      ))}
      {open && (
        <span className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="default" onClick={() => void respond(comment.id, 'take')}>
            Übernehmen
          </Button>
          <Button size="sm" className="bg-background" onClick={() => void respond(comment.id, 'drop')}>
            Verwerfen
          </Button>
        </span>
      )}
      {comment.response !== undefined && (
        <span>
          <Button size="sm" variant="ghost" onClick={() => void respond(comment.id, null)}>
            Rückgängig
          </Button>
        </span>
      )}
    </div>
  );
}

/** An AI review as a card; its remarks and their discussion are the thread, one shared session. */
export function ReviewCard({ message }: { message: Review }) {
  const [open, setOpen] = useState(false);
  const fixed = message.comments.filter((c) => c.state === 'fixed').length;
  const dropped = message.comments.filter((c) => c.state === 'dropped' || c.response === 'drop').length;
  const taken = message.comments.filter((c) => c.response === 'take').length;
  const pending = message.comments.filter((c) => c.state === 'open' && c.response === undefined).length;
  const replies = message.comments.length + message.comments.reduce((n, c) => n + c.replies.length, 0) + (message.thread?.replies.length ?? 0);
  const members = message.thread?.session?.members ?? [message.author];
  return (
    <>
      <article aria-label={message.title} className="surface-agent flex max-w-[640px] flex-col gap-2 rounded-[14px] px-3.5 py-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Icon name="check" size={15} />
          <strong className="font-[650]">{message.title}</strong>
          <span className="flex-1" />
          <Badge tone={pending > 0 ? 'warn' : 'ok'}>{pending > 0 ? `${pending} offen` : '✓ geklärt'}</Badge>
        </div>
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge tone="ok" className="text-[11px]">
            ✓ {fixed} behoben
          </Badge>
          <Badge className="text-[11px]">{dropped} verworfen</Badge>
          {taken > 0 && (
            <Badge tone="agent" className="text-[11px]">
              {taken} in Arbeit
            </Badge>
          )}
        </span>
      </article>
      <span className="flex items-center gap-1">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="jump text-muted-foreground">
          {open ? 'Thread einklappen ▴' : `${replies} Antworten ▾`}
        </button>
      </span>
      {open && (
        <div role="group" aria-label="Thread" className="flex max-w-[640px] flex-col gap-2.5 rounded-[14px] bg-background p-2.5 text-sm">
          <SessionBar members={members} />
          <div className="surface-agent flex flex-col gap-1 rounded-xl px-3 py-2">
            <strong className="text-[13px] font-bold">Zusammenfassung</strong>
            <span className="text-[13px]">{message.summary}</span>
          </div>
          {message.comments.map((c, i) => (
            <Remark key={c.id} comment={c} n={i + 1} total={message.comments.length} author={message.author} />
          ))}
          {message.thread?.replies.map((r) => (
            <div key={r.id} className="flex items-start gap-2.5 rounded-xl bg-card px-3 py-2.5">
              <Avatar actor={r.author} size="sm" className="mt-0.5" labelled />
              <div>
                <strong className="font-[650]">{r.author.name}</strong> <span className="text-xs text-muted-foreground">{at(r.at)}</span>
                <p className="m-0 mt-0.5">{r.text}</p>
              </div>
            </div>
          ))}
          <ReplyBox channelId={message.channelId} messageId={message.id} placeholder="Antworten · alle sehen dieselbe Session" />
        </div>
      )}
    </>
  );
}
