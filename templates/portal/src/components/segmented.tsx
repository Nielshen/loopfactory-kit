import { cn } from '@/lib/utils';

/** A small segmented control: one pressed option out of a few. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded-full bg-muted p-[3px]">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={o.id === value}
          onClick={() => onChange(o.id)}
          className={cn(
            'min-h-7 cursor-pointer rounded-full border-0 px-2.5 text-xs font-[650]',
            o.id === value ? 'bg-card text-foreground shadow-[var(--shadow-card)]' : 'bg-transparent text-muted-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
