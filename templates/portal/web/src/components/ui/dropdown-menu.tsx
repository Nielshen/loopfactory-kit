import { DropdownMenu as Primitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** shadcn/ui dropdown menu, trimmed to the parts the console uses. */
export const DropdownMenu = Primitive.Root;
export const DropdownMenuTrigger = Primitive.Trigger;
export const DropdownMenuRadioGroup = Primitive.RadioGroup;

export function DropdownMenuContent({ className, sideOffset = 8, ...props }: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        className={cn(
          'z-50 flex min-w-56 flex-col gap-0.5 rounded-[var(--radius-card)] bg-popover p-1.5 text-popover-foreground shadow-[var(--shadow-popover)] outline outline-1 -outline-offset-1 outline-border',
          className,
        )}
        {...props}
      />
    </Primitive.Portal>
  );
}

const item =
  'flex min-h-10 cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 text-sm font-semibold no-underline outline-none data-[highlighted]:bg-muted';

export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof Primitive.Item>) {
  return <Primitive.Item data-slot="dropdown-menu-item" className={cn(item, className)} {...props} />;
}

export function DropdownMenuRadioItem({ className, children, ...props }: ComponentProps<typeof Primitive.RadioItem>) {
  return (
    <Primitive.RadioItem data-slot="dropdown-menu-radio-item" className={cn(item, 'min-h-11', className)} {...props}>
      <span className="w-3.5 font-bold text-primary" aria-hidden="true">
        <Primitive.ItemIndicator>✓</Primitive.ItemIndicator>
      </span>
      {children}
    </Primitive.RadioItem>
  );
}

export function DropdownMenuCheckboxItem({ className, children, ...props }: ComponentProps<typeof Primitive.CheckboxItem>) {
  return (
    <Primitive.CheckboxItem data-slot="dropdown-menu-checkbox-item" className={cn(item, 'min-h-11', className)} {...props}>
      <span className="w-3.5 font-bold text-primary" aria-hidden="true">
        <Primitive.ItemIndicator>✓</Primitive.ItemIndicator>
      </span>
      {children}
    </Primitive.CheckboxItem>
  );
}

export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof Primitive.Label>) {
  return <Primitive.Label className={cn('px-2.5 pb-1 pt-2 text-xs font-bold text-muted-foreground', className)} {...props} />;
}

export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof Primitive.Separator>) {
  return <Primitive.Separator className={cn('mx-1.5 my-1 h-px bg-border', className)} {...props} />;
}
