import { useEffect, useState, type ReactNode } from 'react';
import type { State } from '@/api/cache';
import type { ApiErrorCode } from '@/api/errors';
import type { Session } from '@/api/gen';
import { Nav } from '@/components/nav';
import { de } from '@/text/de';
import { entries, findEntry, type NavEntry } from '@/navigation';
import { hasFeature, useSession } from '@/resources';
import { navigate, to, useRoute, type Route } from '@/router';
import { useRuntime } from '@/runtime';
import { EmptyEntry } from '@/screens/admin/page';
import { Chat } from '@/screens/chat/chat';
import { Files } from '@/screens/files/files';
import { useFilesSource } from '@/screens/files/source';
import { Projects } from '@/screens/projects/list';
import { isProjectTab, ProjectScreen, tabsFor } from '@/screens/projects/project';
import { Stub } from '@/screens/stub';

function NotFound() {
  return <Stub title="Nicht gefunden" />;
}

/** A switched-on entry: its screen where it has one, else its empty state. */
function EntryScreen({ entry }: { entry: NavEntry }) {
  const files = useFilesSource();
  if (entry.id === 'dateien' && files !== null) return <Files entry={entry} />;
  return <EmptyEntry entry={entry} />;
}

/** The screen of a route; a route whose feature the session lacks is not found. */
function screen(route: Route, session: Session): { section: string; view: ReactNode } {
  const [first, second, third] = route.path;
  const features = session.features;
  if (first === 'chat' && hasFeature(session, 'chat')) return { section: 'chat', view: <Chat channelId={second} route={route} session={session} /> };
  if (first === 'projekte' && hasFeature(session, 'projects')) {
    if (second === undefined) return { section: 'projekte', view: <Projects session={session} /> };
    const tab = third ?? 'ueberblick';
    if (isProjectTab(tab) && tabsFor(session).some((t) => t.id === tab)) {
      return { section: 'projekte', view: <ProjectScreen key={second} projectId={second} tab={tab} session={session} /> };
    }
  }
  const admin = first === 'verwaltung' ? findEntry('verwaltung', second, features) : undefined;
  if (admin) return { section: 'verwaltung', view: <EntryScreen entry={admin} /> };
  const top = second === undefined ? findEntry('top', first, features) : undefined;
  if (top) return { section: top.id, view: <EntryScreen entry={top} /> };
  return { section: '', view: <NotFound /> };
}

/** Where the console starts: the first switched-on entry, Chat when there is one. */
export function startPath(session: Session): string | undefined {
  return entries('top', session.features)[0]?.id;
}

/** Without a session: signing in, or why it failed. */
function NoSession({ state, code }: { state: State; code: ApiErrorCode | undefined }) {
  if (state === 'loading') return <main className="p-8 text-muted-foreground">Lädt …</main>;
  const returnTo = `${window.location.pathname}${window.location.hash}`;
  return (
    <main className="mx-auto box-border flex max-w-[640px] flex-col items-start gap-3 px-6 py-10">
      <h1 className="m-0 text-[22px] font-[650]">{code === 'unauthenticated' ? 'Nicht angemeldet' : 'Die Konsole ist gerade nicht erreichbar'}</h1>
      <p className="m-0 text-muted-foreground">{de.errors[code ?? 'internal']}</p>
      {code === 'unauthenticated' && (
        <a className="jump" href={`/auth/login?return_to=${encodeURIComponent(returnTo)}`}>
          Anmelden ↗
        </a>
      )}
    </main>
  );
}

/**
 * The console shell: navigation plus the screen for the current route. It
 * waits for the session, which says what may be shown: an entry or a route
 * whose feature it does not list is absent.
 */
export function Console() {
  const route = useRoute();
  const { client, poller } = useRuntime();
  const session = useSession();
  const data = session.data;
  // A 401 clears the cache, the session included: say so instead of loading forever.
  const [expired, setExpired] = useState(false);
  useEffect(() => client.onSessionExpired(() => setExpired(true)), [client]);
  useEffect(() => {
    if (data !== undefined) setExpired(false);
  }, [data]);
  const start = data === undefined ? undefined : startPath(data);
  const atRoot = route.path.length === 0;
  useEffect(() => {
    if (data !== undefined) poller.setHints(data.poll);
  }, [poller, data]);
  useEffect(() => {
    if (atRoot && start !== undefined) navigate(to(start));
  }, [atRoot, start]);
  if (data === undefined) {
    return (
      <div className="min-h-screen">
        <NoSession state={expired ? 'error' : session.state} code={expired ? 'unauthenticated' : session.error?.code} />
      </div>
    );
  }
  const { section, view } = atRoot ? { section: start ?? '', view: null } : screen(route, data);
  return (
    <div className="min-h-screen">
      <Nav active={section} session={data} />
      {view}
    </div>
  );
}
