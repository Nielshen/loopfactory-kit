import type { ReactNode } from 'react';

/** "@Mara" as a mention chip. */
export function withMentions(text: string): ReactNode[] {
  return text.split(/(@\p{L}+)/u).map((part, i) =>
    part.startsWith('@') ? (
      <span key={i} className="rounded-[var(--radius-chip)] bg-info-soft px-1.5 font-[650] text-info">
        {part}
      </span>
    ) : (
      part
    ),
  );
}
