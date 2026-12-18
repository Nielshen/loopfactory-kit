import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** shadcn/ui button, styled like the round 5 console: filled, no borders. */
export const buttonVariants = cva(
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border-0 text-sm font-semibold leading-tight no-underline transition-colors disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'bg-primary px-3.5 font-[650] text-primary-foreground hover:bg-primary/90',
        secondary: 'bg-secondary px-3 text-secondary-foreground hover:bg-accent hover:text-accent-foreground',
        ghost: 'bg-transparent px-3 text-muted-foreground hover:bg-muted hover:text-foreground',
        surface: 'surface rounded-full px-3 hover:bg-muted',
      },
      size: {
        default: 'min-h-10',
        sm: 'min-h-8 px-2.5 text-[13px]',
        icon: 'size-10 px-0',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'default' },
  },
);

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button';
  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}
