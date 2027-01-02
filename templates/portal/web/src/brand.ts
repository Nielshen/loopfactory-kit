import type { IconName } from '@/components/icons';

/**
 * The portal's name and mark. A customer puts their own here; colours,
 * fonts and radius are design tokens, overridden in `src/index.css`.
 *
 * The mark is one of the portal's icons, drawn on a tile in `primary`, or a
 * logo of your own: a square picture in `public/`, as `{ file: '/logo.svg' }`.
 * It is shown as it is, in light and dark alike.
 */
export interface Brand {
  readonly name: string;
  readonly mark: IconName | { readonly file: `/${string}` };
}

export const BRAND: Brand = {
  name: 'loopfactory',
  mark: 'logo',
};
