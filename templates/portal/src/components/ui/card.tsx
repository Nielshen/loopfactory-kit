import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** shadcn/ui card as the console's surface: card ground, card radius, soft shadow. */
export function Card({ className, agent = false, ...props }: ComponentProps<'article'> & { agent?: boolean }) {
  return <article data-slot="card" className={cn('surface', agent && 'surface-agent', className)} {...props} />;
}
