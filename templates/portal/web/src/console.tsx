import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { State } from '@/api/cache';
import type { ApiErrorCode } from '@/api/errors';
import type { Session } from '@/api/gen';
import { BottomBar } from '@/components/bottom-bar';
import { Nav, useMineCount } from '@/components/nav';
import { ShortcutsProvider, useShortcut } from '@/components/shortcuts';
import { SignOutLine, useSignOutState } from '@/components/sign-out';
import { ExpiredDialog } from '@/components/state/expired';
import { NewBuildLine } from '@/components/state/new-build';
import { OfflineLine } from '@/components/state/offline';
import { Bone, Loading } from '@/components/state/skeleton';
import { useItemNotifications } from '@/lib/notify';
import { holds, ownerOf } from '@/lib/secret-log';
import { useTitleBadge } from '@/lib/title-badge';
import { chatRoute, entries, entryRoute, findEntry, rememberChannel, sectionOf, type NavEntry } from '@/navigation';
import { hasFeature, useOffen, useProjects, useSecretRecord, useSession } from '@/resources';
import { href, interceptLinks, loginHref, navigate, upgradeHashLink, usePlace, type Place, type Route } from '@/router';
import { useRuntime } from '@/runtime';
import { EmptyEntry } from '@/screens/admin/page';
import { Chat } from '@/screens/chat/chat';
import { useFilesSource } from '@/screens/files/source';
import { Projects } from '@/screens/projects/list';
import { isProjectTab, ProjectScreen, tabHref, tabsFor } from '@/screens/projects/project';
import { Stub } from '@/screens/stub';
import { t } from '@/text';

// The palette is a chunk of its own: it loads on the first ⌘K, not with the console.
const Palette = lazy(() => import('@/components/palette'));
// Dateien is a module most sessions do not have: its screen loads when it is opened.
const Files = lazy(() => import('@/screens/files/files').then((m) => ({ default: m.Files })));
// So few sessions may set a secret that its page loads when it is opened.
const Secrets = lazy(() => import('@/screens/admin/secrets').then((m) => ({ default: m.Secrets })));
const SecretsExpired = lazy(() => import('@/screens/admin/secrets').then((m) => ({ default: m.SecretsExpired })));

/** The element the skip link, the palette and the shortcuts move focus to. */
export const CONTENT_ID = 'inhalt';

/** Moves focus to the screen, so the next Tab starts in it. */
export function focusContent(): void {
  document.getElementById(CONTENT_ID)?.focus({ preventScroll: true });
}

function NotFound() {
  return <Stub title={t('shell.notFound')} />;
}

/** A switched-on entry: its screen where it has one, else its empty state. */
function EntryScreen({ entry, session }: { entry: NavEntry; session: Session }) {
  const files = useFilesSource();
  if (entry.id === 'dateien' && files !== null) {
    return (
      <Suspense fallback={<main className="p-8 text-muted-foreground">{t('shell.loading')}</main>}>
        <Files entry={entry} />
      </Suspense>
    );
  }
  if (entry.id === 'secrets') {
    return (
      <Suspense fallback={<main className="p-8 text-muted-foreground">{t('shell.loading')}</main>}>
        <Secrets entry={entry} session={session} />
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
      if (admin) return <EntryScreen entry={admin} session={session} />;
      break;
    }
    case 'entry': {
      const top = findEntry('top', route.entry, features);
      if (top) return <EntryScreen entry={top} session={session} />;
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

/** The navigation bar's shape, while the session loads. */
const SHELL_SKELETON = (
  <div className="flex min-h-14 items-center gap-3 border-b border-border bg-card px-3 py-2 md:min-h-16 md:px-6">
    <span className="size-[30px] rounded-[10px] bg-muted" />
    <Bone className="w-28" />
  </div>
);

/** Without a session: signing in, or why it failed. The sign-in brings the user back here. */
function NoSession({ state, code }: { state: State; code: ApiErrorCode | undefined }) {
  if (state === 'loading') return <Loading loading label={t('shell.console')} skeleton={SHELL_SKELETON} />;
  return (
    <main className="mx-auto box-border flex max-w-[640px] flex-col items-start gap-3 px-6 py-10">
      <h1 className="m-0 text-[22px] font-[650]">{code === 'unauthenticated' ? t('shell.signedOut') : t('shell.unreachable')}</h1>
      <p className="m-0 text-muted-foreground">{t(`errors.${code ?? 'internal'}`)}</p>
      {code === 'unauthenticated' && (
        <a className="jump" href={loginHref()}>
          {t('shell.signIn')}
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
      {t('shell.skip')}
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

/**
 * Scrolls to `#<anchor>` once its element exists: `/projekte/<id>/<tab>#<anchor>`.
 * The element may come later than the screen (a lazy tab, data still
 * loading), so it watches the document until it appears or the place changes.
 */
function useFragment(place: Place): void {
  const done = useRef('');
  const key = `${place.path}#${place.fragment}`;
  const { fragment } = place;
  useEffect(() => {
    if (fragment === '' || done.current === key) return undefined;
    const jump = (): boolean => {
      const target = document.getElementById(fragment);
      if (target === null) return false;
      done.current = key;
      target.scrollIntoView({ block: 'start' });
      return true;
    };
    if (jump()) return undefined;
    const observer = new MutationObserver(() => {
      if (jump()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [key, fragment]);
}

const NO_PROJECTS: readonly never[] = [];

/**
 * What the console tells outside the page: the Offen count in the tab
 * title and on the icon, and a browser notification for a new item with
 * me once the user opted in.
 */
function Signals({ session }: { session: Session }) {
  const offenOn = hasFeature(session, 'chat') && hasFeature(session, 'offen');
  const mine = useMineCount(offenOn);
  const offen = useOffen(offenOn);
  const projects = useProjects(offenOn && hasFeature(session, 'projects'));
  useTitleBadge(offenOn ? mine : 0);
  useItemNotifications(offen.data?.items, projects.data?.items ?? NO_PROJECTS);
  return null;
}

/** The lines above the navigation: no connection, a new build, a sign-out that failed. One live region for all. */
function StatusLines() {
  return (
    <div role="status">
      <OfflineLine />
      <NewBuildLine />
      <SignOutLine />
    </div>
  );
}

function Shell({ session, place, expired = false }: { session: Session; place: Place; expired?: boolean }) {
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
      <StatusLines />
      <Nav active={sectionOf(route)} session={session} onPalette={openPalette} />
      <div id={CONTENT_ID} tabIndex={-1} className="outline-none">
        {screen(place, session)}
      </div>
      <BottomBar route={route} session={session} onPalette={openPalette} />
      {/* Behind the expired dialog no key moves the console. */}
      {!expired && <ShellKeys session={session} place={place} onPalette={togglePalette} />}
      <Signals session={session} />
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
  const { client, poller, secretLog } = useRuntime();
  const session = useSession();
  // A 401 clears the cache, the session included: say so instead of loading forever.
  const [expired, setExpired] = useState(false);
  useEffect(() => client.onSessionExpired(() => setExpired(true)), [client]);
  // The session of the last screen: an expiry keeps the console under its dialog.
  const [last, setLast] = useState<Session | undefined>(undefined);
  const current = session.data;
  useEffect(() => {
    if (current === undefined) return;
    setExpired(false);
    setLast(current);
    secretLog.keepOnly(ownerOf(current));
  }, [current, secretLog]);
  // A sign-out clears the cache: the console stays as it was until the
  // browser leaves, or, when it failed, until the session is back, so its
  // status line can say so and keep the focus.
  const signOut = useSignOutState();
  const signingOut = signOut.running;
  const data = current ?? (expired || signingOut || signOut.failed !== undefined ? last : undefined);
  // An expired session takes the form with it, and the sign-in this page's memory.
  const secrets = useSecretRecord(data);
  const onSecrets = place.route.name === 'admin' && place.route.page === 'secrets' && hasFeature(data, 'secrets');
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
  return (
    <>
      <Shell session={data} place={place} expired={expired && current === undefined} />
      {expired && current === undefined && !signingOut && (
        <ExpiredDialog>
          {(onSecrets || holds(secrets)) && (
            <Suspense fallback={null}>
              <SecretsExpired record={secrets} />
            </Suspense>
          )}
        </ExpiredDialog>
      )}
    </>
  );
}

/** The console: the key map around the shell. */
export function Console() {
  return (
    <ShortcutsProvider>
      <ConsoleShell />
    </ShortcutsProvider>
  );
}
