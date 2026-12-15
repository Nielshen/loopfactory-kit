import { useState } from 'react';
import { Icon } from '@/components/icons';
import { Avatar, Monogram } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { Actor, BallItem, Channel as ChannelData, Project } from '@/data/contracts';
import { useLoad } from '@/data/source';
import { split, waitsOnMe } from '@/lib/open';
import { cn } from '@/lib/utils';
import { to, type Route } from '@/router';
import { Channel } from './channel';
import { Glance } from './glance';
import { Offen } from './offen';

interface Groups {
  readonly platform: readonly ChannelData[];
  readonly apps: readonly ChannelData[];
  readonly general: readonly ChannelData[];
  readonly direct: readonly ChannelData[];
}

function group(channels: readonly ChannelData[], projects: readonly Project[]): Groups {
  const kindOf = (c: ChannelData) => projects.find((p) => p.id === c.projectId)?.kind;
  return {
    platform: channels.filter((c) => c.kind === 'project' && kindOf(c) === 'platform'),
    apps: channels.filter((c) => c.kind === 'project' && kindOf(c) !== 'platform'),
    general: channels.filter((c) => c.kind === 'general'),
    direct: channels.filter((c) => c.kind === 'direct'),
  };
}

function ChannelIcon({ channel, project }: { channel: ChannelData; project: Project | undefined }) {
  if (channel.peer) return <Avatar actor={channel.peer} size="sm" />;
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

/** The sidebar: Offen first, then the platform, the apps, general channels, direct chats. */
function Sidebar({
  groups,
  current,
  count,
  items,
  me,
  projects,
}: {
  groups: Groups;
  current: string | undefined;
  count: number;
  items: readonly BallItem[];
  me: Actor;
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
          <ChannelIcon channel={c} project={projects.find((p) => p.id === c.projectId)} />
          <span className="min-w-0 flex-1 truncate">{c.name}</span>
          {waitsOnMe(c, items, me) && WAITING}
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
      <a
        href={to('chat')}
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
      <label className="mx-0.5 mb-1 flex min-h-9 items-center gap-2 rounded-[10px] bg-muted px-2.5 text-sm text-muted-foreground">
        <Icon name="search" size={14} />
        <span className="sr-only">Kanal suchen</span>
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Kanal suchen" className="min-w-0 flex-1 border-0 bg-transparent text-foreground outline-none" />
      </label>
      {section('Plattform', groups.platform)}
      {section('Apps', groups.apps)}
      {section('Kanäle', groups.general)}
      {section('Direkt', groups.direct)}
      <div className="flex flex-wrap items-center gap-3 px-2.5 pb-0.5 pt-3.5 text-xs font-semibold text-muted-foreground" aria-hidden="true">
        <span className="inline-flex items-center gap-1.5">
          <Avatar actor={{ id: 'legend-human', kind: 'human', name: 'Mensch', initials: 'M' }} size="sm" />
          Mensch
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Avatar actor={{ id: 'legend-agent', kind: 'agent', name: 'Agent', initials: 'A' }} size="sm" />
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
function PhoneBar({ groups, current, count, items, me }: { groups: Groups; current: ChannelData | undefined; count: number; items: readonly BallItem[]; me: Actor }) {
  const entry = (c: ChannelData) => (
    <DropdownMenuItem key={c.id} asChild>
      <a href={to(`chat/${c.id}`)}>
        <span className="flex-1">{c.kind === 'direct' ? c.name : `# ${c.name}`}</span>
        {waitsOnMe(c, items, me) && WAITING}
      </a>
    </DropdownMenuItem>
  );
  return (
    <div className="flex items-center gap-2 md:hidden">
      <DropdownMenu>
        <DropdownMenuTrigger className="surface flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 text-sm font-semibold" aria-label="Kanal wählen">
          {current ? (current.kind === 'direct' ? current.name : `# ${current.name}`) : 'Offen'}
          <span aria-hidden="true" className="text-muted-foreground">
            ▾
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-[70vh] w-64 overflow-auto">
          <DropdownMenuItem asChild>
            <a href={to('chat')}>
              <span className="flex-1 font-bold">Offen</span>
              <Badge tone="count">{count}</Badge>
            </a>
          </DropdownMenuItem>
          <DropdownMenuLabel>Plattform</DropdownMenuLabel>
          {groups.platform.map(entry)}
          <DropdownMenuLabel>Apps</DropdownMenuLabel>
          {groups.apps.map(entry)}
          <DropdownMenuLabel>Kanäle</DropdownMenuLabel>
          {groups.general.map(entry)}
          <DropdownMenuLabel>Direkt</DropdownMenuLabel>
          {groups.direct.map(entry)}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="flex-1" />
      {current && (
        <a href={to('chat')} className="jump min-h-10 text-sm" aria-label={`Offen in allen Projekten: ${count}`}>
          Offen
          <Badge tone="count" className="text-[11px]">
            {count}
          </Badge>
        </a>
      )}
    </div>
  );
}

/** Chat, the centre of the console: Offen and every channel. */
export function Chat({ channelId, route }: { channelId: string | undefined; route: Route }) {
  const me = useLoad((s) => s.me());
  const items = useLoad((s) => s.ball(), 'ball');
  const channels = useLoad((s) => s.channels());
  const projects = useLoad((s) => s.projects());
  if (me === undefined || items === undefined || channels === undefined || projects === undefined) {
    return <main className="p-8 text-muted-foreground">Lädt …</main>;
  }
  const groups = group(channels, projects);
  const channel = channels.find((c) => c.id === channelId);
  const count = split(items, me).mine.length;
  const highlight = route.query.get('m') ?? undefined;
  return (
    <main className="mx-auto box-border flex max-w-[1440px] flex-col gap-3 px-3 pb-8 pt-3 md:flex-row md:items-start md:gap-4 md:px-6 md:pt-4">
      <Sidebar groups={groups} current={channel?.id} count={count} items={items} me={me} projects={projects} />
      <PhoneBar groups={groups} current={channel} count={count} items={items} me={me} />
      <div className="flex min-w-0 flex-[999_1_640px] flex-col gap-3.5">
        {channelId !== undefined && channel === undefined ? (
          <section className="surface p-6">
            <h1 className="m-0 text-[19px] font-[650]">Kanal nicht gefunden</h1>
          </section>
        ) : channel === undefined ? (
          <>
            <Glance projects={projects} />
            <Offen items={items} me={me} projects={projects} />
          </>
        ) : (
          <Channel
            channel={channel}
            items={items}
            me={me}
            projects={projects}
            {...(highlight ? { highlight } : {})}
            startWithDraft={route.query.get('entwurf') === '1'}
            prefill={route.query.get('frage') ?? ''}
          />
        )}
      </div>
    </main>
  );
}
