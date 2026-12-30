/**
 * Abmelden (plan 2.4 and 5.1): `POST /auth/logout` through the client,
 * which clears the cache whatever the answer (`logout` in api/cache.ts),
 * then the browser leaves for the login provider's end-session page.
 *
 * Clearing the cache drops the session too. While the sign-out runs the
 * shell keeps the last session (console.tsx), so a failure lands in the
 * status line of a console that is still there; the reads the clear
 * dropped are loaded again.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { logout, type Cache } from '@/api/cache';
import type { LogoutAnswer } from '@/api/gen';
import { Button } from '@/components/ui/button';
import { useRuntime } from '@/runtime';
import { t } from '@/text';

/** Hosts on which plain http is a local login provider, as in development; elsewhere only https. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Where the browser goes after the sign-out: the login provider's
 * end-session page when the server names one on https (http only on
 * loopback), else the console's start, which then says "Nicht angemeldet".
 */
export function afterSignOut(answer: LogoutAnswer, origin: string): string {
  if (answer.endSessionUrl === undefined) return '/';
  try {
    const target = new URL(answer.endSessionUrl, origin);
    const ok = target.protocol === 'https:' || (target.protocol === 'http:' && LOOPBACK.has(target.hostname));
    return ok ? target.href : '/';
  } catch {
    return '/';
  }
}

/**
 * The sign-out's state, outside React: `running` from the click until the
 * browser leaves or the sign-out failed; `failed` says why, until the next
 * try or until it is dismissed.
 */
export interface SignOutState {
  readonly running: boolean;
  readonly failed?: string;
}

interface Store {
  get: () => SignOutState;
  set: (next: SignOutState) => void;
  subscribe: (listener: () => void) => () => void;
}

/** One store per tab's runtime, keyed by its cache, which the sign-out clears. */
const stores = new WeakMap<Cache, Store>();

function storeOf(cache: Cache): Store {
  const found = stores.get(cache);
  if (found !== undefined) return found;
  let state: SignOutState = { running: false };
  const listeners = new Set<() => void>();
  const store: Store = {
    get: () => state,
    set(next) {
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  stores.set(cache, store);
  return store;
}

/**
 * The sign-out's state. While it runs, the shell keeps the last session:
 * the cache's clear must not take the console, its status line or its
 * focus away, and no "Sitzung abgelaufen" may show on the way out.
 */
export function useSignOutState(): SignOutState {
  const store = storeOf(useRuntime().cache);
  return useSyncExternalStore(store.subscribe, store.get);
}

/** Signs out, then leaves for the end-session page; a failure goes to the status line. */
export function useSignOut(): () => Promise<void> {
  const { client, cache, signingOut } = useRuntime();
  return useCallback(async () => {
    const { set } = storeOf(cache);
    set({ running: true });
    const result = await logout(client, cache);
    // A 401: the session had ended already, so there is nothing left to end here.
    if (result.ok || result.status === 401) {
      signingOut();
      // Still running: the page is about to go.
      window.location.assign(afterSignOut(result.ok ? result.value : {}, window.location.origin));
      return;
    }
    set({ running: false, failed: t(`errors.${result.error.code}`) });
    // Still signed in: load again what the cleared cache dropped, the session first of all.
    cache.invalidate('/api/v1', true);
  }, [client, cache, signingOut]);
}

/**
 * The status line of a sign-out that failed: still signed in, why, and
 * another try, which takes the focus, as the menu that had it is gone.
 */
export function SignOutLine() {
  const { failed } = useSignOutState();
  const { cache } = useRuntime();
  const signOut = useSignOut();
  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (failed !== undefined) again.current?.focus();
  }, [failed]);
  if (failed === undefined) return null;
  return (
    <p data-state="sign-out-failed" className="m-0 flex min-h-9 flex-wrap items-center justify-center gap-3 bg-warn-soft px-4 text-sm font-semibold text-warn">
      <span>{t('account.signOutFailed', failed)}</span>
      <Button ref={again} type="button" size="sm" variant="secondary" onClick={() => void signOut()}>
        {t('account.signOutAgain')}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => storeOf(cache).set({ running: false })}>
        {t('account.dismiss')}
      </Button>
    </p>
  );
}
