/**
 * The two empty states of plan 3.2, after Primer: `unused`, nothing here
 * yet, says what will be here and the one next step; `done`, everything
 * dealt with, is a calm line and what is with others. Never a blank area.
 */
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Empty({
  kind,
  title,
  next,
  children,
  className,
}: {
  kind: 'unused' | 'done';
  /** "Noch keine App", "Nichts offen bei dir." */
  title: string;
  /** The one next step, for `unused`. */
  next?: { label: string; href: string } | undefined;
  /** What will be here (`unused`), or what is with others (`done`). */
  children?: ReactNode;
  className?: string;
}) {
  if (kind === 'done') {
    return (
      <div data-state="empty-done" className={cn('flex flex-col gap-0.5 px-2 py-2.5 text-sm text-muted-foreground', className)}>
        <p className="m-0">{title}</p>
        {children !== undefined && <p className="m-0 text-xs">{children}</p>}
      </div>
    );
  }
  return (
    <div data-state="empty-unused" className={cn('flex flex-col items-start gap-1.5 px-2 py-4', className)}>
      <p className="m-0 text-[15px] font-[650]">{title}</p>
      {children !== undefined && <p className="m-0 max-w-[62ch] text-sm text-muted-foreground">{children}</p>}
      {next !== undefined && (
        <a href={next.href} className="jump text-sm">
          {next.label}
        </a>
      )}
    </div>
  );
}
