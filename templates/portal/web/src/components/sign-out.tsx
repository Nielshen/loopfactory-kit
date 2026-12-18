/**
 * Abmelden (plan 2.4 and 5.1): `POST /auth/logout` through the client,
 * which clears the cache whatever the answer (`logout` in api/cache.ts),
 * then the browser leaves for the login provider's end-session page.
 *
 * Clearing the cache drops the session too, so the shell goes back to
 * loading and the account menu is gone. A sign-out that failed reloads
 * what the screens watch and is kept here, outside React: the shell's
 * status line says so once the session is back.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { logout } from '@/api/cache';
import type { LogoutAnswer } from '@/api/gen';
import { Button } from '@/components/ui/button';
import { useRuntime } from '@/runtime';
import { t } from '@/text';

/**
 * Where the browser goes after the sign-out: the login provider's
 * end-session page when the component names one on http or https, else
 * the console's start, which then says "Nicht angemeldet".
 */
export function afterSignOut(answer: LogoutAnswer, origin: string): string {
  if (answer.endSessionUrl === undefined) return '/';
  try {
    const target = new URL(answer.endSessionUrl, origin);
    return target.protocol === 'https:' || target.protocol === 'http:' ? target.href : '/';
  } catch {
    return '/';
  }
}

let failed: string | undefined;
const listeners = new Set<() => void>();

function setFailed(why: string | undefined): void {
  failed = why;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Why the last sign-out failed, until the next try or until it is dismissed. */
export function useSignOutFailed(): string | undefined {
  return useSyncExternalStore(subscribe, () => failed);
}

/** Signs out, then leaves for the end-session page; a failure goes to the status line. */
export function useSignOut(): () => Promise<void> {
  const { client, cache } = useRuntime();
  return useCallback(async () => {
    setFailed(undefined);
    const result = await logout(client, cache);
    // A 401: the session had ended already, so there is nothing left to end here.
    if (result.ok || result.status === 401) window.location.assign(afterSignOut(result.ok ? result.value : {}, window.location.origin));
    else {
      setFailed(t(`errors.${result.error.code}`));
      // Still signed in: load again what the cleared cache dropped, the session first of all.
      cache.invalidate('/api/v1', true);
    }
  }, [client, cache]);
}

/** The status line of a sign-out that failed: still signed in, why, and another try. */
export function SignOutLine() {
  const why = useSignOutFailed();
  const signOut = useSignOut();
  if (why === undefined) return null;
  return (
    <p data-state="sign-out-failed" className="m-0 flex min-h-9 flex-wrap items-center justify-center gap-3 bg-warn-soft px-4 text-sm font-semibold text-warn">
      <span>{t('account.signOutFailed', why)}</span>
      <Button type="button" size="sm" variant="secondary" onClick={() => void signOut()}>
        {t('account.signOutAgain')}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setFailed(undefined)}>
        {t('account.dismiss')}
      </Button>
    </p>
  );
}
