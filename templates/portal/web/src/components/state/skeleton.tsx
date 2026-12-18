/**
 * Loading (plan 3.1, 3.2): nothing new for the first 200 ms, then a
 * skeleton in the final layout for at least 300 ms, so that it does not
 * flash. One `role="status"` announcement per load and `aria-busy` on the
 * region while it loads. A revalidation of data already shown is not a
 * load: the cache keeps it `ready` or `stale`, never `loading`.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { useRuntime } from '@/runtime';
import { de } from '@/text/de';

export const SKELETON_DELAY_MS = 200;
export const SKELETON_MIN_MS = 300;

/** Whether the skeleton of a load shows now, timed by the runtime's clock. */
export function useSkeleton(loading: boolean): boolean {
  const { clock } = useRuntime();
  const [shown, setShown] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    if (loading && !shown) {
      return clock.after(SKELETON_DELAY_MS, () => {
        since.current = clock.now();
        setShown(true);
      });
    }
    if (!loading && shown) return clock.after(Math.max(0, since.current + SKELETON_MIN_MS - clock.now()), () => setShown(false));
    return undefined;
  }, [loading, shown, clock]);
  return shown;
}

/**
 * A region that loads: `skeleton` while the skeleton shows, nothing before
 * it, `children` once loaded. `label` names what loads ("Offen"). Keep it
 * mounted across the load and pass the real `loading`: a `Loading` that is
 * taken away when the data comes cannot hold its skeleton the 300 ms.
 */
export function Loading({
  loading,
  label,
  skeleton,
  className,
  children,
}: {
  loading: boolean;
  label: string;
  skeleton: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const shown = useSkeleton(loading);
  return (
    <div aria-busy={loading || shown ? true : undefined} className={className}>
      {/* Always there, so that the text is announced when it comes. */}
      <p role="status" className="sr-only">
        {shown ? de.states.loading(label) : ''}
      </p>
      {shown ? skeleton : loading ? null : children}
    </div>
  );
}

/** A bar of the skeleton: the height of a line of text. */
export function Bone({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn('block h-3.5 rounded-md bg-muted motion-safe:animate-pulse', className)} />;
}

const WIDTHS = ['w-3/4', 'w-1/2', 'w-2/3', 'w-5/6', 'w-2/5'];

/** `rows` rows of a list: a mark and two lines each, as the rows that come will be. */
export function SkeletonRows({ rows, className }: { rows: number; className?: string }) {
  return (
    <div aria-hidden="true" className={cn('flex flex-col gap-1', className)}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-14 items-center gap-3 px-2.5 py-2">
          <span className="size-7 shrink-0 rounded-full bg-muted motion-safe:animate-pulse" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Bone className={WIDTHS[i % WIDTHS.length]} />
            <Bone className="h-2.5 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}
