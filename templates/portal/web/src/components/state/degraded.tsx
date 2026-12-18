/**
 * Degraded (plan 3.2, 4.8): one source down must not take a screen down.
 * The section keeps its last data with "Monitoring ist gerade nicht
 * erreichbar · Stand 14:02"; greyed when its own reload failed, plain when
 * only the pulse says its source is down and it still loads. Up or down,
 * it renders the same wrapper around its children.
 */
import type { ReactNode } from 'react';
import type { Snapshot } from '@/api/cache';
import { Icon } from '@/components/icons';
import { cn } from '@/lib/utils';
import { t } from '@/text';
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
  const line = asOf === null ? t('states.unreachable', source) : `${t('states.unreachable', source)} · ${t('states.asOf', clockTime(asOf))}`;
  // The same elements up or down, so the children keep their place in the tree, and the focus in them.
  return (
    <div data-state={down ? 'degraded' : undefined} className={className}>
      {down && (
        <p className="m-0 flex items-center gap-2 px-4 py-2 text-[13px] text-muted-foreground">
          <Icon name="alert" size={14} />
          {line}
        </p>
      )}
      <div className={cn(down && failed && 'opacity-60 grayscale')}>{children}</div>
    </div>
  );
}
