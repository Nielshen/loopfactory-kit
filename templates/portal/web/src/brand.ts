import type { IconName } from '@/components/icons';

/**
 * The portal's name and mark. A customer puts their own here; colours,
 * fonts and radius are design tokens, overridden in `src/index.css`.
 */
export const BRAND: { readonly name: string; readonly mark: IconName } = {
  name: 'loopfactory',
  mark: 'logo',
};

/**
 * A logo of your own in the place of the mark: a square picture in
 * `public/`, such as `/logo.svg`. It is shown as it is, in light and dark.
 */
export const LOGO: `/${string}` | undefined = undefined;
