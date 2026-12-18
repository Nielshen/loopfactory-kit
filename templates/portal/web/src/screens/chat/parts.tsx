import { useState, type FormEvent, type ReactNode } from 'react';
import { Icon } from '@/components/icons';
import { Avatar } from '@/components/people';
import type { Actor, Link, SourceRef } from '@/data/contracts';
import { useActions } from '@/data/source';
import { cn } from '@/lib/utils';

/** "@Mara" as a mention chip. */
export function withMentions(text: string): ReactNode[] {
  return text.split(/(@\p{L}+)/u).map((part, i) =>
    part.startsWith('@') ? (
      <span key={i} className="rounded-[var(--radius-chip)] bg-info-soft px-1.5 font-[650] text-info">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

export function JumpTo({ link }: { link: Link }) {
  return (
    <a href={link.url} title={link.title} className="jump">
      {link.label} ↗
    </a>
  );
}

export function Sources({ sources }: { sources: readonly SourceRef[] }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5" aria-label="Quellen">
      {sources.map((s) => (
        <a key={s.label} href={s.url} className="source-card">
          <Icon name={s.kind === 'code' ? 'code' : 'file'} size={13} />
          {s.label} ↗
        </a>
      ))}
    </span>
  );
}

/** "Gemeinsame Session · läuft auf der Plattform": a thread is one agent session. */
export function SessionBar({ members }: { members: readonly Actor[] }) {
  return (
    <div className="session-bar" title="Ein Thread, eine Agent-Session">
      <span>Gemeinsame Session · läuft auf der Plattform</span>
      <span className="lf-live size-1.5 rounded-full bg-current" aria-hidden="true" />
      <span className="flex-1" />
      <span className="flex" aria-label={`Dabei: ${members.map((m) => m.name).join(', ')}`}>
        {members.map((m, i) => (
          <Avatar key={m.id} actor={m} size="sm" className={cn('shadow-[0_0_0_2px_var(--agent-soft)]', i > 0 && '-ml-1')} />
        ))}
      </span>
    </div>
  );
}

export function ReplyBox({ channelId, messageId, placeholder }: { channelId: string; messageId: string; placeholder: string }) {
  const { send } = useActions();
  const [text, setText] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() === '') return;
    void send(channelId, { text: text.trim(), as: 'me', replyTo: messageId });
    setText('');
  };
  return (
    <form onSubmit={submit} className="flex min-h-9 items-center rounded-[10px] bg-card px-2.5">
      <label className="flex flex-1">
        <span className="sr-only">{placeholder}</span>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={placeholder}
          className="min-w-0 flex-1 border-0 bg-transparent text-sm outline-none"
        />
      </label>
    </form>
  );
}
