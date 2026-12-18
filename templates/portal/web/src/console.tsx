import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { State } from '@/api/cache';
import type { ApiErrorCode } from '@/api/errors';
import type { Session } from '@/api/gen';
import { BottomBar } from '@/components/bottom-bar';
import { Nav } from '@/components/nav';
import { ShortcutsProvider, useShortcut } from '@/components/shortcuts';
import { chatRoute, entries, entryRoute, findEntry, rememberChannel, sectionOf, type NavEntry } from '@/navigation';
import { hasFeature, useSession } from '@/resources';
import { href, interceptLinks, loginHref, navigate, upgradeHashLink, usePlace, type Place, type Route } from '@/router';
import { useRuntime } from '@/runtime';
import { EmptyEntry } from '@/screens/admin/page';
import { Chat } from '@/screens/chat/chat';
import { useFilesSource } from '@/screens/files/source';
import { Projects } from '@/screens/projects/list';
import { isProjectTab, ProjectScreen, tabHref, tabsFor } from '@/screens/projects/project';
import { Stub } from '@/screens/stub';
import { de } from '@/text/de';

// The palette is a chunk of its own: it loads on the first ⌘K, not with the console.
const Palette = lazy(() => import('@/components/palette'));
// Dateien is a module most sessions do not have: its screen loads when it is opened.
const Files = lazy(() => import('@/screens/files/files').then((m) => ({ default: m.Files })));

/** The element the skip link, the palette and the shortcuts move focus to. */
export const CONTENT_ID = 'inhalt';

/** Moves focus to the screen, so the next Tab starts in it. */
export function focusContent(): void {
  document.getElementById(CONTENT_ID)?.focus({ preventScroll: true });
}

function NotFound() {
  return <Stub title="Nicht gefunden" />;
}

/** A switched-on entry: its screen where it has one, else its empty state. */
function EntryScreen({ entry }: { entry: NavEntry }) {
  const files = useFilesSource();
  if (entry.id === 'dateien' && files !== null) {
    return (
      <Suspense fallback={<main className="p-8 text-muted-foreground">Lädt …</main>}>
        <Files entry={entry} />
      </Suspense>
    );
  }
  return <EmptyEntry entry={entry} />;
}

/** The screen of a route; a route whose feature the session lacks is not found. */
function screen(place: Place, session: Session): ReactNode {
  const { route } = place;
  const features = session.features;
  const chat = hasFeature(session, 'chat');
  switch (route.name) {
    case 'root':
      // A session without any entry: the navigation alone.
      return <main />;
    case 'chat':
      if (chat) return <Chat channelId={undefined} query={place.query} session={session} />;
      break;
    case 'offen':
      if (chat && hasFeature(session, 'offen')) return <Chat channelId={undefined} query={place.query} session={session} />;
      break;
    case 'channel':
      if (chat) return <Chat channelId={route.channel} message={route.message} query={place.query} session={session} />;
      break;
    case 'projects':
      if (hasFeature(session, 'projects')) return <Projects session={session} />;
      break;
    case 'project':
      if (hasFeature(session, 'projects') && isProjectTab(route.tab) && tabsFor(session).some((t) => t.id === route.tab)) {
        return <ProjectScreen key={route.project} projectId={route.project} tab={route.tab} session={session} />;
      }
      break;
    case 'admin': {
      const admin = findEntry('verwaltung', route.page, features);
      if (admin) return <EntryScreen entry={admin} />;
      break;
    }
    case 'entry': {
      const top = findEntry('top', route.entry, features);
      if (top) return <EntryScreen entry={top} />;
      break;
    }
    case 'not-found':
      break;
  }
  return <NotFound />;
}

/** Where the console starts: the first switched-on entry, Chat when there is one. */
export function startRoute(session: Session): Route | undefined {
  const first = entries('top', session.features)[0];
  return first === undefined ? undefined : entryRoute(first);
}

/** Without a session: signing in, or why it failed. The sign-in brings the user back here. */
function NoSession({ state, code }: { state: State; code: ApiErrorCode | undefined }) {
  if (state === 'loading') return <main className="p-8 text-muted-foreground">Lädt …</main>;
  return (
    <main className="mx-auto box-border flex max-w-[640px] flex-col items-start gap-3 px-6 py-10">
      <h1 className="m-0 text-[22px] font-[650]">{code === 'unauthenticated' ? 'Nicht angemeldet' : 'Die Konsole ist gerade nicht erreichbar'}</h1>
      <p className="m-0 text-muted-foreground">{de.errors[code ?? 'internal']}</p>
      {code === 'unauthenticated' && (
        <a className="jump" href={loginHref()}>
          Anmelden ↗
        </a>
      )}
    </main>
  );
}

/** The first tab stop of the page: jumps past the navigation to the screen. */
function SkipLink() {
  return (
    <a
      href={`#${CONTENT_ID}`}
      onClick={(event) => {
        event.preventDefault();
        focusContent();
      }}
      className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-primary-foreground focus:no-underline"
    >
      Zum Inhalt springen
    </a>
  );
}

/** The next or previous of a project's tabs, for `[` and `]`. */
function stepTab(route: Route, session: Session, step: 1 | -1): string | undefined {
  if (route.name !== 'project') return undefined;
  const tabs = tabsFor(session);
  const at = tabs.findIndex((t) => t.id === route.tab);
  const next = tabs[(at + step + tabs.length) % tabs.length];
  return at < 0 || next === undefined || tabs.length < 2 ? undefined : tabHref(route.project, next.id);
}

/** The shell's own shortcuts: the palette, `g o`, `g p`, `g c` and the project's tabs. */
function ShellKeys({ session, place, onPalette }: { session: Session; place: Place; onPalette: () => void }) {
  const chat = hasFeature(session, 'chat');
  const go = (target: string | undefined) => {
    if (target === undefined) return;
    navigate(target);
    focusContent();
  };
  useShortcut('palette', onPalette);
  useShortcut('go-offen', () => go(href({ name: 'offen' })), chat && hasFeature(session, 'offen'));
  useShortcut('go-projekte', () => go(href({ name: 'projects' })), hasFeature(session, 'projects'));
  useShortcut('go-channel', () => go(href(chatRoute())), chat);
  const inProject = place.route.name === 'project' && tabsFor(session).length > 1;
  useShortcut('prev-tab', () => go(stepTab(place.route, session, -1)), inProject);
  useShortcut('next-tab', () => go(stepTab(place.route, session, 1)), inProject);
  return null;
}

/** Scrolls to `#<anchor>` once its element exists: `/projekte/<id>/<tab>#<anchor>`. */
function useFragment(place: Place): void {
  const done = useRef('');
  useEffect(() => {
    const key = `${place.path}#${place.fragment}`;
    if (place.fragment === '' || done.current === key) return;
    const target = document.getElementById(place.fragment);
    if (target === null) return;
    done.current = key;
    target.scrollIntoView({ block: 'start' });
  });
}

function Shell({ session, place }: { session: Session; place: Place }) {
  const [palette, setPalette] = useState(false);
  const togglePalette = useCallback(() => setPalette((open) => !open), []);
  const openPalette = useCallback(() => setPalette(true), []);
  const closePalette = useCallback(() => setPalette(false), []);
  const choose = useCallback((target: string) => {
    setPalette(false);
    navigate(target);
    // After the palette has gone and the screen is there.
    window.requestAnimationFrame(focusContent);
  }, []);
  const { route } = place;
  useEffect(() => {
    if (route.name === 'channel') rememberChannel(route.channel);
  }, [route]);
  // A link that took focus with it leaves focus nowhere: put it on the screen.
  // Not on the first screen, whose first Tab belongs to the skip link.
  const firstPath = useRef(place.path);
  useEffect(() => {
    if (place.path === firstPath.current) return;
    firstPath.current = '';
    const active = document.activeElement;
    if (active === null || active === document.body || !active.isConnected) focusContent();
  }, [place.path]);
  useFragment(place);
  return (
    <div className="min-h-screen max-sm:pb-[calc(64px+env(safe-area-inset-bottom))]">
      <SkipLink />
      <Nav active={sectionOf(route)} session={session} onPalette={openPalette} />
      <div id={CONTENT_ID} tabIndex={-1} className="outline-none">
        {screen(place, session)}
      </div>
      <BottomBar route={route} session={session} onPalette={openPalette} />
      <ShellKeys session={session} place={place} onPalette={togglePalette} />
      {palette && (
        <Suspense fallback={null}>
          <Palette session={session} onChoose={choose} onClose={closePalette} />
        </Suspense>
      )}
    </div>
  );
}

/**
 * The console shell: navigation plus the screen for the current route. It
 * waits for the session, which says what may be shown: an entry or a route
 * whose feature it does not list is absent.
 */
function ConsoleShell() {
  const place = usePlace();
  const { client, poller } = useRuntime();
  const session = useSession();
  const data = session.data;
  // A 401 clears the cache, the session included: say so instead of loading forever.
  const [expired, setExpired] = useState(false);
  useEffect(() => client.onSessionExpired(() => setExpired(true)), [client]);
  useEffect(() => {
    if (data !== undefined) setExpired(false);
  }, [data]);
  useEffect(() => {
    upgradeHashLink();
    return interceptLinks();
  }, []);
  const start = data === undefined ? undefined : startRoute(data);
  const atRoot = place.route.name === 'root';
  useEffect(() => {
    if (data !== undefined) poller.setHints(data.poll);
  }, [poller, data]);
  useEffect(() => {
    if (atRoot && start !== undefined) navigate(href(start), { replace: true });
  }, [atRoot, start]);
  if (data === undefined) {
    return (
      <div className="min-h-screen">
        <NoSession state={expired ? 'error' : session.state} code={expired ? 'unauthenticated' : session.error?.code} />
      </div>
    );
  }
  if (atRoot && start !== undefined) return <div className="min-h-screen" />;
  return <Shell session={data} place={place} />;
}

/** The console: the key map around the shell. */
export function Console() {
  return (
    <ShortcutsProvider>
      <ConsoleShell />
    </ShortcutsProvider>
  );
}
