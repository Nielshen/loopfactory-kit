import { useEffect, type ReactNode } from 'react';
import type { DemoAccounts } from '@/components/account';
import { Nav } from '@/components/nav';
import { useSession } from '@/data/source';
import { can, roleLine } from '@/lib/roles';
import { findEntry, type NavEntry } from '@/navigation';
import { navigate, to, useRoute, type Route } from '@/router';
import { Costs } from '@/screens/admin/costs';
import { EmptyEntry, NoAccess } from '@/screens/admin/page';
import { Files } from '@/screens/files/files';
import { Team } from '@/screens/admin/team';
import { Chat } from '@/screens/chat/chat';
import { Projects } from '@/screens/projects/list';
import { isProjectTab, ProjectScreen } from '@/screens/projects/project';
import { Stub } from '@/screens/stub';
import type { Session } from '@/data/contracts';

/** The built screens of switched-on entries; the rest show their empty state. */
function entryScreen(entry: NavEntry): ReactNode {
  if (entry.id === 'kosten') return <Costs entry={entry} />;
  if (entry.id === 'team') return <Team entry={entry} />;
  if (entry.id === 'dateien') return <Files entry={entry} />;
  return <EmptyEntry entry={entry} />;
}

/** An entry's screen if the session's roles allow it; the server refuses the data either way. */
function guarded(entry: NavEntry, session: Session | undefined): ReactNode {
  if (session === undefined) return <main className="p-8 text-muted-foreground">Lädt …</main>;
  if (entry.requires !== undefined && !can(session, entry.requires)) return <NoAccess entry={entry} roles={roleLine(session)} />;
  return entryScreen(entry);
}

function screen(route: Route, session: Session | undefined): { section: string; view: ReactNode } {
  const [first, second, third] = route.path;
  if (first === 'chat') return { section: 'chat', view: <Chat channelId={second} route={route} /> };
  if (first === 'projekte' && second === undefined) return { section: 'projekte', view: <Projects /> };
  if (first === 'projekte' && second !== undefined) {
    const tab = third ?? 'ueberblick';
    if (isProjectTab(tab)) return { section: 'projekte', view: <ProjectScreen key={second} projectId={second} tab={tab} route={route} /> };
  }
  const admin = first === 'verwaltung' ? findEntry('verwaltung', second) : undefined;
  if (admin) return { section: 'verwaltung', view: guarded(admin, session) };
  const top = second === undefined ? findEntry('top', first) : undefined;
  if (top) return { section: top.id, view: guarded(top, session) };
  return { section: 'chat', view: <Stub title="Nicht gefunden" /> };
}

/**
 * The console shell: navigation plus the screen for the current route. Chat
 * is the start. `demo` offers other sample accounts in the account menu.
 */
export function Console({ demo }: { demo?: DemoAccounts }) {
  const route = useRoute();
  const session = useSession();
  const atRoot = route.path.length === 0;
  useEffect(() => {
    if (atRoot) navigate(to('chat'));
  }, [atRoot]);
  const { section, view } = atRoot ? { section: 'chat', view: null } : screen(route, session);
  return (
    <div className="min-h-screen">
      <Nav active={section} demo={demo} />
      {view}
    </div>
  );
}
