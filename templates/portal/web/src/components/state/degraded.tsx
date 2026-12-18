/**
 * Degraded (plan 3.2, 4.8): one source down must not take a screen down.
 * The section keeps its last data with "Monitoring ist gerade nicht
 * erreichbar · Stand 14:02"; greyed when its own reload failed, plain when
 * only the pulse says its source is down and it still loads.
 */
import type { ReactNode } from 'react';
import type { Snapshot } from '@/api/cache';
import { Icon } from '@/components/icons';
import { cn } from '@/lib/utils';
import { de } from '@/text/de';
import { clockTime, failedDown, useAsOf, useDown, type Section } from './stale';

export function Degraded({
  snapshot,
  source,
  section,
  className,
  children,
}: {
  snapshot: Snapshot<unknown>;
  /** The source as a subject: "Monitoring", "Die Alarmquelle". */
  source: string;
  /** The pulse's section the data comes from. */
  section?: Section;
  className?: string;
  children: ReactNode;
}) {
  const asOf = useAsOf(snapshot, section);
  const down = useDown(snapshot, section);
  const failed = failedDown(snapshot);
  if (!down || snapshot.data === undefined) return <>{children}</>;
  const line = asOf === null ? de.states.unreachable(source) : `${de.states.unreachable(source)} · ${de.states.asOf(clockTime(asOf))}`;
  return (
    <div data-state="degraded" className={className}>
      <p className="m-0 flex items-center gap-2 px-4 py-2 text-[13px] text-muted-foreground">
        <Icon name="alert" size={14} />
        {line}
      </p>
      <div className={cn(failed && 'opacity-60 grayscale')}>{children}</div>
    </div>
  );
}
