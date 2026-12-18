/**
 * `t(key, ...params)`: the one way a screen says something. A key is the
 * dot path of a text in the catalogue (`'states.retry'`); the compiler
 * knows every path, so a typo or a removed text fails `tsc`. A text that
 * takes values is a function in the catalogue, and `t` takes exactly its
 * parameters (`t('states.loading', 'Die Projekte')`); a plain one takes
 * none. Word order and plural live in the catalogue, so a second language
 * is a second catalogue file of the same shape, not a code change.
 *
 * The texts of the lazily loaded chunks (Dateien, the palette, the
 * shortcut help, the Monitoring tab) are a catalogue of their own,
 * `text/de-lazy.ts`, read through the `t` of `text/lazy.ts`, which knows
 * both catalogues: they load with their chunk and add nothing to the
 * first page. Import `text/lazy` only from such a chunk;
 * `no-literals.test.ts` holds the list.
 */
import { de } from './de';

/** A text: a sentence, or a function from its values to one. */
type Text = string | ((...params: never[]) => string);

/** Every dot path of `C` that ends at a text. */
export type KeyOf<C> = {
  [K in keyof C & string]: C[K] extends Text ? K : C[K] extends object ? `${K}.${KeyOf<C[K]>}` : never;
}[keyof C & string];

/** The text at dot path `K` of `C`. */
type At<C, K extends string> = K extends `${infer Head}.${infer Rest}`
  ? Head extends keyof C
    ? At<C[Head], Rest>
    : never
  : K extends keyof C
    ? C[K]
    : never;

/** The values the text at `K` takes: its function's parameters, or none. */
export type ParamsOf<C, K extends string> = At<C, K> extends (...params: infer P) => string ? P : [];

export type Catalogue = typeof de;
export type TextKey = KeyOf<Catalogue>;

/** A typed `t` over one catalogue. */
export function textOf<C extends object>(catalogue: C): <K extends KeyOf<C>>(key: K, ...params: ParamsOf<C, K>) => string {
  return (key, ...params) => {
    let at: unknown = catalogue;
    for (const part of key.split('.')) at = (at as Record<string, unknown>)[part];
    return typeof at === 'function' ? (at as (...values: unknown[]) => string)(...params) : (at as string);
  };
}

/** The text at `key`, with its values filled in. */
export const t = textOf(de);
