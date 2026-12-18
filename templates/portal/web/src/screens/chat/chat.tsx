import { useState } from 'react';
import type { Snapshot } from '@/api/cache';
import type { BallItem, Channel as ChannelData, OffenPage, Project, Session } from '@/api/gen';
import { Icon } from '@/components/icons';
import { ErrorState } from '@/components/state/error';
import { Forbidden } from '@/components/state/forbidden';
import { Bone, Loading, SkeletonRows } from '@/components/state/skeleton';
import { Avatar, Monogram } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { split, waitsOnMe } from '@/lib/open';
import { cn } from '@/lib/utils';
import { hasFeature, useChannels, useOffen, useProjects, useRetry } from '@/resources';
import { href, to } from '@/router';
import { Channel } from './channel';
import { Glance } from './glance';
import { Offen } from './offen';

interface Groups {
  readonly platform: readonly ChannelData[];
  readonly apps: readonly ChannelData[];
  readonly general: readonly ChannelData[];
}

function group(channels: readonly ChannelData[], projects: readonly Project[]): Groups {
  const kindOf = (c: ChannelData) => projects.find((p) => p.id === c.project)?.kind;
  return {
    platform: channels.filter((c) => c.kind === 'project' && kindOf(c) === 'platform'),
    apps: channels.filter((c) => c.kind === 'project' && kindOf(c) !== 'platform'),
    general: channels.filter((c) => c.kind === 'general'),
  };
}

function ChannelIcon({ project }: { project: Project | undefined }) {
  if (project?.kind === 'platform')
    return (
      <span aria-hidden="true" className="flex size-[18px] items-center justify-center rounded-[5px] bg-primary text-primary-foreground">
        <Icon name="server" size={11} strokeWidth={2.4} />
      </span>
    );
  if (project) return <Monogram name={project.name} size="xs" />;
  return (
    <span aria-hidden="true" className="w-[18px] text-center text-muted-foreground">
      #
    </span>
  );
}

const WAITING = (
  <span role="img" aria-label="wartet auf dich" title="Wartet auf dich" className="waiting-dot" />
);

/** The sidebar: Offen first, then the platform, the apps, general channels. */
function Sidebar({
  groups,
  current,
  count,
  items,
  projects,
}: {
  groups: Groups;
  current: string | undefined;
  /** What waits on me; `undefined` without Offen. */
  count: number | undefined;
  items: readonly BallItem[];
  projects: readonly Project[];
}) {
  const [find, setFind] = useState('');
  const matches = (c: ChannelData) => c.name.toLowerCase().includes(find.trim().toLowerCase());
  const link = (c: ChannelData) => {
    const active = c.id === current;
    return (
      <li key={c.id}>
        <a
          href={to(`chat/${c.id}`)}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'flex min-h-9 items-center gap-2 rounded-[10px] px-2.5 text-sm no-underline',
            active ? 'bg-accent font-[650] text-accent-foreground' : 'text-foreground hover:bg-muted',
          )}
        >
          <ChannelIcon project={projects.find((p) => p.id === c.project)} />
          <span className="min-w-0 flex-1 truncate">{c.name}</span>
          {waitsOnMe(c, items) && WAITING}
        </a>
      </li>
    );
  };
  const section = (title: string, list: readonly ChannelData[]) => {
    const shown = list.filter(matches);
    if (shown.length === 0) return null;
    return (
      <>
        <h2 className="m-0 px-2.5 pb-1 pt-3 text-xs font-bold text-muted-foreground">{title}</h2>
        <ul aria-label={title} className="m-0 flex list-none flex-col gap-px p-0">
          {shown.map(link)}
        </ul>
      </>
    );
  };
  return (
    <nav aria-label="Kanäle" className="surface hidden max-w-[248px] flex-[1_1_220px] flex-col gap-px px-2 py-3 md:flex">
      {count !== undefined && (
        <a
          href={href({ name: 'offen' })}
          aria-current={current === undefined ? 'page' : undefined}
          className={cn(
            'mb-1.5 flex min-h-10 items-center gap-2 rounded-[10px] px-2.5 text-sm font-bold no-underline',
            current === undefined ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-muted',
          )}
        >
          <Icon name="inbox" />
          <span className="flex-1">Offen</span>
          {count > 0 && (
            <Badge tone="count" className="px-1.5 text-[11px]" title="Bei mir">
              {count}
            </Badge>
          )}
        </a>
      )}
      <label className="mx-0.5 mb-1 flex min-h-9 items-center gap-2 rounded-[10px] bg-muted px-2.5 text-sm text-muted-foreground">
        <Icon name="search" size={14} />
        <span className="sr-only">Kanal suchen</span>
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Kanal suchen" className="min-w-0 flex-1 border-0 bg-transparent text-foreground outline-none" />
      </label>
      {section('Plattform', groups.platform)}
      {section('Apps', groups.apps)}
      {section('Kanäle', groups.general)}
      <div className="flex flex-wrap items-center gap-3 px-2.5 pb-0.5 pt-3.5 text-xs font-semibold text-muted-foreground" aria-hidden="true">
        <span className="inline-flex items-center gap-1.5">
          <Avatar actor={{ kind: 'human', name: 'Mensch' }} size="sm" />
          Mensch
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Avatar actor={{ kind: 'agent', name: 'Agent' }} size="sm" />
          Agent
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="waiting-dot" />
          wartet auf dich
        </span>
      </div>
    </nav>
  );
}

/** On a phone the sidebar folds into a channel picker; Offen stays one tap away. */
function PhoneBar({ groups, current, count, items }: { groups: Groups; current: ChannelData | undefined; count: number | undefined; items: readonly BallItem[] }) {
  const entry = (c: ChannelData) => (
    <DropdownMenuItem key={c.id} asChild>
      <a href={to(`chat/${c.id}`)}>
        <span className="flex-1"># {c.name}</span>
        {waitsOnMe(c, items) && WAITING}
      </a>
    </DropdownMenuItem>
  );
  return (
    <div className="flex items-center gap-2 md:hidden">
      <DropdownMenu>
        <DropdownMenuTrigger className="surface flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 text-sm font-semibold" aria-label="Kanal wählen">
          {current ? `# ${current.name}` : count === undefined ? 'Kanal' : 'Offen'}
          <span aria-hidden="true" className="text-muted-foreground">
            ▾
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-[70vh] w-64 overflow-auto">
          {count !== undefined && (
            <DropdownMenuItem asChild>
              <a href={href({ name: 'offen' })}>
                <span className="flex-1 font-bold">Offen</span>
                <Badge tone="count">{count}</Badge>
              </a>
            </DropdownMenuItem>
          )}
          <DropdownMenuLabel>Plattform</DropdownMenuLabel>
          {groups.platform.map(entry)}
          <DropdownMenuLabel>Apps</DropdownMenuLabel>
          {groups.apps.map(entry)}
          <DropdownMenuLabel>Kanäle</DropdownMenuLabel>
          {groups.general.map(entry)}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="flex-1" />
      {current && count !== undefined && (
        <a href={href({ name: 'offen' })} className="jump min-h-10 text-sm" aria-label={`Offen in allen Projekten: ${count}`}>
          Offen
          <Badge tone="count" className="text-[11px]">
            {count}
          </Badge>
        </a>
      )}
    </div>
  );
}

/** Loaded, or known to have failed: a failed part leaves its place empty instead of holding the screen. */
function settled(snapshot: Snapshot<unknown>): boolean {
  return snapshot.data !== undefined || snapshot.state === 'error' || snapshot.state === 'forbidden';
}

/** The chat's layout while it loads: the sidebar and a list, in their final places. */
const CHAT_SKELETON = (
  <div className="mx-auto box-border flex max-w-[1440px] flex-col gap-3 px-3 pb-8 pt-3 md:flex-row md:items-start md:gap-4 md:px-6 md:pt-4">
    <div className="surface hidden max-w-[248px] flex-[1_1_220px] flex-col gap-3 px-4 py-4 md:flex">
      <Bone className="w-2/3" />
      <Bone className="w-1/2" />
      <Bone className="w-3/4" />
      <Bone className="w-1/2" />
    </div>
    <div className="surface flex min-w-0 flex-[999_1_640px] flex-col">
      <div className="border-b border-border px-4 py-4">
        <Bone className="h-5 w-24" />
      </div>
      <SkeletonRows rows={4} className="px-3 py-3" />
    </div>
  </div>
);

/** Without a channel: Offen when the session has it, else a pointer to the channels. */
function Start({ offen, projects, glance }: { offen: Snapshot<OffenPage> | undefined; projects: readonly Project[]; glance: boolean }) {
  const retry = useRetry();
  if (offen === undefined) {
    return (
      <section className="surface p-6">
        <h1 className="m-0 text-[19px] font-[650]">Chat</h1>
        <p className="m-0 pt-1 text-muted-foreground">Wähle einen Kanal.</p>
      </section>
    );
  }
  const items = offen.data?.items;
  return (
    <>
      {glance && <Glance />}
      {items !== undefined ? (
        <Offen items={items} projects={projects} snapshot={offen} />
      ) : offen.state === 'forbidden' ? (
        <Forbidden what="Offen" />
      ) : (
        offen.error !== null && <ErrorState what="Offen" error={offen.error} works="Die Kanäle funktionieren weiter." onRetry={() => retry('offen')} />
      )}
    </>
  );
}

/**
 * Chat, the centre of the console: Offen and every channel. Offen, and the
 * projects' names and kinds, only when the session has their features.
 */
export function Chat({
  channelId,
  message,
  query,
  session,
}: {
  channelId: string | undefined;
  /** The message a link points at: `/chat/<channel>/<message>`. */
  message?: string | undefined;
  query: URLSearchParams;
  session: Session;
}) {
  const withOffen = hasFeature(session, 'offen');
  const withProjects = hasFeature(session, 'projects');
  const channels = useChannels();
  const offen = useOffen(withOffen);
  const projects = useProjects(withProjects);
  const retry = useRetry();
  if (channels.data === undefined) {
    if (channels.state === 'forbidden') {
      return (
        <main className="mx-auto box-border max-w-[1440px] px-3 pt-3 md:px-6 md:pt-4">
          <Forbidden what="die Kanäle" />
        </main>
      );
    }
    if (channels.state === 'error' && channels.error !== null) {
      return (
        <main className="mx-auto box-border max-w-[1440px] px-3 pt-3 md:px-6 md:pt-4">
          <ErrorState what="Die Kanäle" plural error={channels.error} onRetry={() => retry('chat.channels')} />
        </main>
      );
    }
  }
  // Mounted from the first render on, so that a skeleton once shown stays its 300 ms.
  const loading = channels.data === undefined || (withOffen && !settled(offen)) || (withProjects && !settled(projects));
  return (
    <main>
      <Loading loading={loading} label="Chat" skeleton={CHAT_SKELETON}>
        {loading ? null : body()}
      </Loading>
    </main>
  );

  /** The chat once its parts are there. */
  function body() {
    const list = channels.data?.items ?? [];
    const projectList = projects.data?.items ?? [];
    const items = offen.data?.items;
    const groups = group(list, projectList);
    const channel = list.find((c) => c.id === channelId);
    const count = items === undefined ? undefined : split(items).mine.length;
    const highlight = message;
    return (
      <div className="mx-auto box-border flex max-w-[1440px] flex-col gap-3 px-3 pb-8 pt-3 md:flex-row md:items-start md:gap-4 md:px-6 md:pt-4">
        <Sidebar groups={groups} current={channel?.id} count={count} items={items ?? []} projects={projectList} />
        <PhoneBar groups={groups} current={channel} count={count} items={items ?? []} />
        <div className="flex min-w-0 flex-[999_1_640px] flex-col gap-3.5">
          {channelId !== undefined && channel === undefined ? (
            <section className="surface p-6">
              <h1 className="m-0 text-[19px] font-[650]">Kanal nicht gefunden</h1>
            </section>
          ) : channel === undefined ? (
            <Start offen={withOffen ? offen : undefined} projects={projectList} glance={withProjects} />
          ) : (
            <Channel
              key={channel.id}
              channel={channel}
              items={items}
              projects={projectList}
              session={session}
              {...(highlight ? { highlight } : {})}
              reply={query.has('antwort')}
              prefill={query.get('frage') ?? ''}
            />
          )}
        </div>
      </div>
    );
  }
}
