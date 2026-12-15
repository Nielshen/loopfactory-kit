import { useEffect, useState } from 'react';
import { Icon } from '@/components/icons';
import { Avatar } from '@/components/people';
import type { Actor, BallItem, Channel as ChannelData, Project } from '@/data/contracts';
import { useCan, useLoad, useSession } from '@/data/source';
import { split } from '@/lib/open';
import { cn } from '@/lib/utils';
import { to } from '@/router';
import { Composer } from './composer';
import { MineRow, OtherRow, useItemActions } from './items';
import { MessageItem } from './messages';

/** The slim "N offen hier ▾" strip: Offen, filtered to this channel's project. */
export function OpenHere({ items, me, projectId, projects }: { items: readonly BallItem[]; me: Actor; projectId: string; projects: readonly Project[] }) {
  const [open, setOpen] = useState(false);
  const { run, toast } = useItemActions();
  const { mine, others } = split(items, me, projectId);
  if (mine.length + others.length === 0 && toast === null) return null;
  const label = mine.length > 0 ? `${mine.length} offen hier` : `${others.length} bei anderen`;
  return (
    <div className="border-b border-border bg-agent-tint">
      <div className="flex min-h-10 flex-wrap items-center gap-2 pl-4 pr-3 text-[13px]">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="jump -ml-1.5 min-h-8 px-1.5 text-[13px] text-agent">
          {mine.length > 0 && <span className="waiting-dot" aria-hidden="true" />}
          {label} {open ? '▴' : '▾'}
        </button>
        {toast}
        <span className="flex-1" />
        <a href={to('chat')} className="jump text-muted-foreground">
          Alle Projekte ↗
        </a>
      </div>
      {open && (
        <div className="flex flex-col gap-0.5 px-3 pb-2.5 pt-1.5">
          {mine.length > 0 && (
            <ul aria-label="Offen hier: bei mir" className="m-0 flex list-none flex-col gap-0.5 p-0">
              {mine.map((item) => (
                <MineRow key={item.id} item={item} projects={projects} run={run} compact />
              ))}
            </ul>
          )}
          {others.length > 0 && (
            <>
              <h2 className="m-0 px-2.5 pb-1 pt-1.5 text-xs font-bold text-muted-foreground">Bei anderen</h2>
              <ul aria-label="Offen hier: bei anderen" className="m-0 flex list-none flex-col gap-0.5 p-0">
                {others.map((item) => (
                  <OtherRow key={item.id} item={item} projects={projects} compact />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** One channel: header, the "offen hier" strip, the messages, the composer. */
export function Channel({
  channel,
  items,
  me,
  projects,
  highlight,
  startWithDraft,
  prefill,
}: {
  channel: ChannelData;
  items: readonly BallItem[];
  me: Actor;
  projects: readonly Project[];
  highlight?: string;
  startWithDraft: boolean;
  prefill: string;
}) {
  const messages = useLoad((s) => s.messages(channel.id), `messages:${channel.id}`);
  const session = useSession();
  const allowed = useCan();
  const project = projects.find((p) => p.id === channel.projectId);
  // Customers read the platform's channel: status and maintenance notices, no writing.
  const readOnly = project?.kind === 'platform' && !allowed('platform.full');
  // Until the session is there, neither the composer nor the read-only note.
  const deciding = project?.kind === 'platform' && session === undefined;
  const title = channel.kind === 'direct' ? channel.name : `# ${channel.name}`;

  useEffect(() => {
    if (highlight === undefined || messages === undefined) return;
    const target = document.getElementById(`msg-${highlight}`);
    if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlight, messages]);

  return (
    <section aria-labelledby="channel-title" className="surface flex min-w-0 flex-col">
      <header className="flex flex-wrap items-center gap-2.5 border-b border-border px-4 py-3">
        <h1 id="channel-title" className="m-0 text-[19px] font-[650]">
          {title}
        </h1>
        {project && (
          <a href={to(`projekte/${project.id}`)} className="jump" title="Zum Projekt">
            {project.name} ↗
          </a>
        )}
        <span className="flex-1" />
        <span className="flex max-sm:hidden" aria-label={`${channel.members.length} im Kanal`}>
          {channel.members.map((m, i) => (
            <Avatar key={m.id} actor={m} size="sm" className={cn('shadow-[0_0_0_2px_var(--card)]', i > 0 && '-ml-1')} />
          ))}
        </span>
      </header>
      {channel.projectId !== undefined && <OpenHere items={items} me={me} projectId={channel.projectId} projects={projects} />}
      <ol aria-label="Nachrichten" className="m-0 flex flex-1 list-none flex-col gap-[18px] p-4">
        {messages === undefined && <li className="text-muted-foreground">Lädt …</li>}
        {messages?.map((m) => (
          <MessageItem key={m.id} message={m} highlighted={m.id === highlight} />
        ))}
      </ol>
      {deciding ? null : readOnly ? (
        <p className="m-0 flex items-center gap-2 border-t border-border px-4 py-3 text-sm text-muted-foreground">
          <Icon name="lock" size={14} />
          Nur lesen: Status und Wartungshinweise der Plattform.
        </p>
      ) : (
        <Composer key={channel.id} channel={channel} startWithDraft={startWithDraft} prefill={prefill} />
      )}
    </section>
  );
}
