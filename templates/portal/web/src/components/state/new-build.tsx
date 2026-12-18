/**
 * New build (plan 3.1): when an answer's `Lf-Build` differs from the first
 * one this tab saw, or a lazy chunk of the old build fails to load
 * (`vite:preloadError`), the console offers "Neue Version · Neu laden".
 * Nothing reloads on its own: the user may be typing.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useRuntime } from '@/runtime';
import { de } from '@/text/de';

/** Whether a newer build is out than the one this tab runs. */
export function useNewBuild(): boolean {
  const { client } = useRuntime();
  const [newer, setNewer] = useState(false);
  useEffect(() => client.onNewBuild(() => setNewer(true)), [client]);
  useEffect(() => {
    const failed = () => setNewer(true);
    window.addEventListener('vite:preloadError', failed);
    return () => window.removeEventListener('vite:preloadError', failed);
  }, []);
  return newer;
}

/** The line that offers the reload; nothing while this build is current. */
export function NewBuildLine({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const newer = useNewBuild();
  if (!newer) return null;
  return (
    <p data-state="new-build" className="m-0 flex min-h-9 items-center justify-center gap-3 bg-accent px-4 text-sm font-semibold text-accent-foreground">
      <span>{de.build.line}</span>
      <Button type="button" size="sm" variant="default" onClick={reload}>
        {de.build.reload}
      </Button>
    </p>
  );
}
