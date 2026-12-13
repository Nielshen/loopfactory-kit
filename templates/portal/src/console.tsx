import { useEffect, type ReactNode } from 'react';
import { Nav, type Section } from '@/components/nav';
import { navigate, to, useRoute, type Route } from '@/router';
import { Chat } from '@/screens/chat/chat';
import { Projects } from '@/screens/projects/list';
import { isProjectTab, ProjectScreen } from '@/screens/projects/project';
import { Stub } from '@/screens/stub';

const ADMIN_PAGES: Record<string, string> = {
  kosten: 'Kosten',
  secrets: 'Secrets',
  team: 'Team & Zugriff',
};

function screen(route: Route): { section: Section; view: ReactNode } {
  const [first, second, third] = route.path;
  if (first === 'chat') return { section: 'chat', view: <Chat channelId={second} route={route} /> };
  if (first === 'projekte' && second === undefined) return { section: 'projekte', view: <Projects /> };
  if (first === 'projekte' && second !== undefined) {
    const tab = third ?? 'ueberblick';
    if (isProjectTab(tab)) return { section: 'projekte', view: <ProjectScreen key={second} projectId={second} tab={tab} route={route} /> };
  }
  if (first === 'verwaltung' && second !== undefined && second in ADMIN_PAGES) {
    return { section: 'verwaltung', view: <Stub title={ADMIN_PAGES[second] ?? second} /> };
  }
  return { section: 'chat', view: <Stub title="Nicht gefunden" /> };
}

/** The console shell: navigation plus the screen for the current route. Chat is the start. */
export function Console() {
  const route = useRoute();
  const atRoot = route.path.length === 0;
  useEffect(() => {
    if (atRoot) navigate(to('chat'));
  }, [atRoot]);
  const { section, view } = atRoot ? { section: 'chat' as const, view: null } : screen(route);
  return (
    <div className="min-h-screen">
      <Nav active={section} />
      {view}
    </div>
  );
}
