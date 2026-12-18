import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** shadcn/ui card as a surface: card ground, card radius, soft shadow. */
export function Card({ className, ...props }: ComponentProps<'article'>) {
  return <article data-slot="card" className={cn('surface p-5', className)} {...props} />;
}
