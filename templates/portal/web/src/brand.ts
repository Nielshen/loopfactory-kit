import type { IconName } from '@/components/icons';

/**
 * The portal's name and mark. A customer puts their own here; colours,
 * fonts and radius are design tokens, overridden in `src/index.css`.
 */
export const BRAND: { readonly name: string; readonly mark: IconName } = {
  name: 'loopfactory',
  mark: 'logo',
};
