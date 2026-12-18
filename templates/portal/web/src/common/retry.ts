/**
 * Retry timing, pure: full jitter and `Retry-After`.
 */

/**
 * Full jitter: a delay drawn evenly from 0 to `min(capMs, baseMs · 2^attempt)`,
 * so that clients that failed together do not retry together.
 * `random` returns a number in [0, 1), as `Math.random` does.
 */
export function fullJitter(attempt: number, random: () => number, baseMs = 300, capMs = 3000): number {
  return Math.floor(random() * Math.min(capMs, baseMs * 2 ** attempt));
}

/**
 * A `Retry-After` value in milliseconds from `now`: whole seconds, or an
 * HTTP date in any of RFC 9110's three forms (IMF-fixdate such as
 * `Wed, 21 Oct 2026 07:28:00 GMT`, RFC 850, asctime, which is UTC without
 * saying so). A past date is 0. `null` when the header is absent or
 * unreadable.
 */
export function retryAfterMs(header: string | null, now: number): number | null {
  if (header === null) return null;
  const value = header.trim();
  if (/^\d{1,9}$/.test(value)) return Number(value) * 1000;
  if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/.test(value)) return null;
  const at = Date.parse(value.endsWith('GMT') ? value : `${value} GMT`);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}
