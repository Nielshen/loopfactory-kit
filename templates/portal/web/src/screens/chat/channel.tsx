import { useEffect, useState } from 'react';
import type { BallItem, Channel as ChannelData, Project, Session } from '@/api/gen';
import { Icon } from '@/components/icons';
import { split } from '@/lib/open';
import { allows, useMessages } from '@/resources';
import { to } from '@/router';
import { de } from '@/text/de';
import { Composer } from './composer';
import { MineRow, OtherRow, useItemActions } from './items';
import { MessageItem } from './messages';

/** The slim "N offen hier ▾" strip: Offen, filtered to this channel's project. */
export function OpenHere({ items, projectId, projects }: { items: readonly BallItem[]; projectId: string; projects: readonly Project[] }) {
  const [open, setOpen] = useState(false);
  const { run, toast } = useItemActions();
  const { mine, others } = split(items, projectId);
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
  projects,
  session,
  highlight,
  prefill,
}: {
  channel: ChannelData;
  /** Offen, when the session has it. */
  items: readonly BallItem[] | undefined;
  projects: readonly Project[];
  session: Session;
  highlight?: string;
  prefill: string;
}) {
  const messages = useMessages(channel.id);
  const project = projects.find((p) => p.id === channel.project);
  const readOnly = !allows(session, 'console.chat.send');
  const list = messages.data?.items;

  useEffect(() => {
    if (highlight === undefined || list === undefined) return;
    const target = document.getElementById(`msg-${highlight}`);
    if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlight, list]);

  return (
    <section aria-labelledby="channel-title" className="surface flex min-w-0 flex-col">
      <header className="flex flex-wrap items-center gap-2.5 border-b border-border px-4 py-3">
        <h1 id="channel-title" className="m-0 text-[19px] font-[650]">
          # {channel.name}
        </h1>
        {project && (
          <a href={to(`projekte/${project.id}`)} className="jump" title="Zum Projekt">
            {project.name} ↗
          </a>
        )}
      </header>
      {channel.project !== undefined && items !== undefined && <OpenHere items={items} projectId={channel.project} projects={projects} />}
      <ol aria-label="Nachrichten" className="m-0 flex flex-1 list-none flex-col gap-[18px] p-4">
        {list === undefined && messages.error === null && <li className="text-muted-foreground">Lädt …</li>}
        {list === undefined && messages.error !== null && <li className="text-bad">{de.errors[messages.error.code]}</li>}
        {list?.length === 0 && <li className="text-muted-foreground">Noch keine Nachrichten.</li>}
        {list?.map((m) => (
          <MessageItem key={m.id} message={m} highlighted={m.id === highlight} projectId={channel.project} />
        ))}
      </ol>
      {readOnly ? (
        <p className="m-0 flex items-center gap-2 border-t border-border px-4 py-3 text-sm text-muted-foreground">
          <Icon name="lock" size={14} />
          Nur lesen: deine Rolle schreibt nicht in Kanäle.
        </p>
      ) : (
        <Composer key={channel.id} channel={channel} prefill={prefill} />
      )}
    </section>
  );
}
