/**
 * Forbidden (plan 3.2): what the role may not see and who can change it.
 * A `403` drops the value (`cache.ts`), so nothing of it stays on screen.
 */
import { Icon } from '@/components/icons';
import { cn } from '@/lib/utils';
import { t } from '@/text';

export function Forbidden({
  what,
  who = t('states.owner'),
  compact = false,
  className,
}: {
  /** What may not be seen, as an object: "die Kanäle", "das Monitoring". */
  what: string;
  /** Who can change the role. */
  who?: string;
  /** Inside a region that has its own heading. */
  compact?: boolean;
  className?: string;
}) {
  const title = t('states.forbiddenTitle', what);
  return (
    <div data-state="forbidden" className={cn('flex flex-col items-start gap-1.5', compact ? 'p-4' : 'surface px-6 py-6', className)}>
      {compact ? (
        <p className="m-0 flex items-center gap-2 font-[650]">
          <Icon name="lock" size={16} />
          {title}
        </p>
      ) : (
        <h2 className="m-0 flex items-center gap-2 text-[17px] font-[650]">
          <Icon name="lock" size={16} />
          {title}
        </h2>
      )}
      <p className="m-0 text-sm text-muted-foreground">
        {t('states.forbiddenText')} {t('states.forbiddenWho', who)}
      </p>
    </div>
  );
}
