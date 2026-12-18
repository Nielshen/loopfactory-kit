/**
 * Offline (plan 3.2): after two pulses in a row without an answer (or a
 * gateway's `502`, `503`, `504`), or while `navigator.onLine` is false, a
 * top line says so; send is disabled and the draft stays. It goes on its
 * own when a pulse gets through again.
 */
import { useSyncExternalStore } from 'react';
import { Icon } from '@/components/icons';
import { useRuntime } from '@/runtime';
import { de } from '@/text/de';

/** Failed pulses in a row before the console counts as offline. */
export const OFFLINE_AFTER = 2;

function subscribeOnline(listener: () => void): () => void {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

/** Whether the console has no connection now. */
export function useOffline(): boolean {
  const { poller } = useRuntime();
  const browserOffline = useSyncExternalStore(subscribeOnline, () => !navigator.onLine);
  const failing = useSyncExternalStore(poller.watchHealth, () => poller.health().failures >= OFFLINE_AFTER);
  return browserOffline || failing;
}

/** The top line while offline; nothing otherwise. */
export function OfflineLine() {
  const offline = useOffline();
  if (!offline) return null;
  return (
    <p data-state="offline" className="m-0 flex min-h-9 items-center justify-center gap-2 bg-warn-soft px-4 text-sm font-semibold text-warn">
      <Icon name="alert" size={14} />
      {de.states.offline}
    </p>
  );
}
