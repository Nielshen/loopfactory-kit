/**
 * `t` for a lazily loaded chunk: the first page's catalogue and the lazy
 * chunks' one together (`de-lazy.ts`). Importing it from a module of the
 * first page would pull the lazy texts into it; `no-literals.test.ts`
 * holds the list of modules that may.
 */
import { de } from './de';
import { deLazy } from './de-lazy';
import { textOf } from './index';

// The two catalogues never share a top-level section, so neither hides the other's.
const disjoint: Extract<keyof typeof de, keyof typeof deLazy> extends never ? true : never = true;
void disjoint;

export const t = textOf({ ...de, ...deLazy });
