/**
 * The console's one data path, wired once per tab: the fetch client, the
 * resource cache and the pulse poller. `main.tsx` makes it over the real
 * `fetch`, or over the fixture responder in `dev:ui` and the demo build;
 * tests make it over a responder of their own. Screens reach it only
 * through `useResource` (`resources.ts`).
 */
import { createContext, createElement, useContext, type ReactNode } from 'react';
import { connect, createCache, refreshOnFocus, type Cache } from '@/api/cache';
import { createClient, type Client, type ClientDeps, type Clock } from '@/api/client';
import { createPoller, documentPresence, type Poller } from '@/api/pulse';
import { CacheProvider } from '@/api/use-resource';
import { createSecretLog, type SecretLog } from '@/lib/secret-log';

export interface Runtime {
  readonly client: Client;
  readonly cache: Cache;
  readonly poller: Poller;
  /** The time the client and the poller use; the state components time themselves by it. */
  readonly clock: Clock;
  /** What this tab knows of the secrets set from it; never a value. */
  readonly secretLog: SecretLog;
  /** Somebody signs out here: `secretLog` is dropped, in the other tabs too. */
  signingOut(): void;
  /** Stops the poller and every listener. */
  dispose(): void;
}

/** Tells the other tabs of a sign-out: they would only see a `401`, as from a session that expired. */
export const SIGN_OUT_CHANNEL = 'loopfactory.sign-out';

const systemClock: Clock = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * The client, the cache and the poller over `deps.fetch`. The cache is
 * cleared on `session-expired` and reloads the session whenever the window
 * gets focus, so a sign-in as someone else in another tab is noticed. The
 * poller is made, not started; the browser's `online` makes it poll at once.
 */
export function createRuntime(deps: Partial<ClientDeps> = {}, win: Window = window): Runtime {
  const clock = deps.clock ?? systemClock;
  const random = deps.random ?? Math.random;
  const client = createClient({ ...deps, clock, random });
  const cache = createCache(clock);
  const poller = createPoller({ client, cache, clock, random, presence: documentPresence(win.document, win) });
  // Back online: the next pulse now, not after the backoff.
  const online = (): void => poller.retryNow();
  win.addEventListener('online', online);
  const secretLog = createSecretLog();
  const signOuts = new BroadcastChannel(SIGN_OUT_CHANNEL);
  signOuts.addEventListener('message', () => secretLog.drop());
  const stops = [() => signOuts.close(), connect(cache, client), refreshOnFocus(cache, win), () => win.removeEventListener('online', online)];
  return {
    client,
    cache,
    poller,
    clock,
    secretLog,
    signingOut() {
      secretLog.drop();
      signOuts.postMessage('');
    },
    dispose() {
      poller.dispose();
      for (const stop of stops) stop();
    },
  };
}

const RuntimeContext = createContext<Runtime | null>(null);

export function RuntimeProvider({ runtime, children }: { runtime: Runtime; children?: ReactNode }): ReactNode {
  return createElement(RuntimeContext.Provider, { value: runtime }, createElement(CacheProvider, { cache: runtime.cache }, children));
}

export function useRuntime(): Runtime {
  const runtime = useContext(RuntimeContext);
  if (runtime === null) throw new Error('the console needs a <RuntimeProvider>');
  return runtime;
}
