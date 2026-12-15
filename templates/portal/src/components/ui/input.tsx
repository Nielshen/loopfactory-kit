import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** A labelled text field in the console's look: muted ground, no border, the ring on focus. */
export function Field({ label, hint, className, id, ...props }: ComponentProps<'input'> & { label: string; hint?: string; id: string }) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-[13px] font-semibold">
        {label}
      </label>
      <input
        id={id}
        aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        className="min-h-11 rounded-[10px] border-0 bg-muted px-3 text-base text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        {...props}
      />
      {hint !== undefined && (
        <span id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </span>
      )}
    </div>
  );
}
