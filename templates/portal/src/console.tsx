import type { ReactNode } from 'react';
import { Nav, type Section } from '@/components/nav';
import { useRoute, type Route } from '@/router';
import { AppScreen, isAppTab } from '@/screens/app';
import { Apps } from '@/screens/apps';
import { Home } from '@/screens/home';
import { Stub } from '@/screens/stub';

const ADMIN_PAGES: Record<string, string> = {
  kosten: 'Kosten',
  secrets: 'Secrets',
  team: 'Team & Zugriff',
  plattform: 'Plattform',
};

function screen(route: Route): { section: Section; view: ReactNode } {
  const [first, second, third] = route.path;
  if (first === undefined) return { section: 'home', view: <Home route={route} /> };
  if (first === 'chat') {
    const question = route.query.get('frage');
    return { section: 'chat', view: <Stub title="Chat">{question ? `Deine Frage an den Agenten: „${question}“` : null}</Stub> };
  }
  if (first === 'apps' && second === undefined) return { section: 'apps', view: <Apps /> };
  if (first === 'apps' && second !== undefined) {
    const tab = third ?? 'ueberblick';
    if (isAppTab(tab)) return { section: 'apps', view: <AppScreen key={second} appId={second} tab={tab} route={route} /> };
  }
  if (first === 'verwaltung' && second !== undefined && second in ADMIN_PAGES) {
    return { section: 'verwaltung', view: <Stub title={ADMIN_PAGES[second] ?? second} /> };
  }
  return { section: 'home', view: <Stub title="Nicht gefunden" /> };
}

/** The console shell: navigation plus the screen for the current route. */
export function Console() {
  const route = useRoute();
  const { section, view } = screen(route);
  return (
    <div className="min-h-screen">
      <Nav active={section} />
      {view}
    </div>
  );
}
