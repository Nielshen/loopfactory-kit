/**
 * Numbers in the console's language: every number a screen shows goes
 * through `Intl` with `LOCALE`, never `toFixed` or a hand-built separator.
 * Dates and times are in `lib/time.ts`. The formatters are made once per
 * shape, since building one costs more than using it.
 */

/** The console's language and region; the catalogue (`text/de.ts`) is in the same one. */
export const LOCALE = 'de-DE';

const numbers = new Map<string, Intl.NumberFormat>();

/** A cached `Intl.NumberFormat` for `options`. */
function numberFormat(options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify(options);
  let format = numbers.get(key);
  if (format === undefined) {
    format = new Intl.NumberFormat(LOCALE, options);
    numbers.set(key, format);
  }
  return format;
}

/** "1.234", "0,75": `n` with at most `digits` decimals. */
export function number(n: number, digits = 0): string {
  return numberFormat({ maximumFractionDigits: digits }).format(n);
}

/** "1.200 €": an amount without cents. */
export function money(amount: number, currency: string): string {
  return numberFormat({ style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
}
