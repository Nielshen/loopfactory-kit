/**
 * Dates, times of day and relative times in the console's language, all
 * through `Intl` with `LOCALE`: no month, weekday or unit is spelled out
 * here. The few words around them ("endet", "gerade eben") are in the
 * catalogue. Times are the browser's local time. A timestamp that does not
 * parse shows as `UNKNOWN` instead of throwing, since `Intl` throws on an
 * invalid date and a render must not.
 */
import { t } from '@/text';
import { LOCALE } from './format';

const MIN = 60_000;

/** What a time that does not parse shows. */
export const UNKNOWN = '–';

function valid(when: string | number): boolean {
  return Number.isFinite(new Date(when).getTime());
}

const clockFormat = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'numeric' });
const dateFormat = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'numeric', year: 'numeric' });
const fullFormat = new Intl.DateTimeFormat(LOCALE, {
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const relative = new Intl.RelativeTimeFormat(LOCALE, { style: 'short', numeric: 'auto' });

/** "14:05": the time of day. */
export function clock(when: string | number): string {
  if (!valid(when)) return UNKNOWN;
  return clockFormat.format(new Date(when));
}

/** "12.12.": the day, without the year. */
export function day(when: string | number): string {
  if (!valid(when)) return UNKNOWN;
  return dayFormat.format(new Date(when));
}

/** "2.3.2026": the day with its year. */
export function date(when: string | number): string {
  if (!valid(when)) return UNKNOWN;
  return dateFormat.format(new Date(when));
}

/** "2.3.2026, 09:00:00": the whole moment, for a tooltip. */
export function full(when: string | number): string {
  if (!valid(when)) return UNKNOWN;
  return fullFormat.format(new Date(when));
}

function sameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString();
}

/**
 * "gerade eben", "vor 12 Min.", "vor 3 Std.", "gestern", "vor 4 Tagen": how
 * long ago `iso` was. Days count in whole 24 hours, not calendar days.
 */
export function ago(iso: string, now: number = Date.now()): string {
  if (!valid(iso)) return UNKNOWN;
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / MIN));
  if (minutes === 0) return t('time.justNow');
  if (minutes < 60) return relative.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return relative.format(-hours, 'hour');
  return relative.format(-Math.floor(hours / 24), 'day');
}

/** Minutes until `iso`, never negative; 0 for a time that does not parse. */
export function minutesUntil(iso: string, now: number = Date.now()): number {
  if (!valid(iso)) return 0;
  return Math.max(0, Math.round((Date.parse(iso) - now) / MIN));
}

/** "endet in 45 Min.", "endet in 5 Std."; "abgelaufen" once it is past. */
export function endsIn(iso: string, now: number = Date.now()): string {
  if (!valid(iso)) return UNKNOWN;
  if (Date.parse(iso) <= now) return t('time.ended');
  const minutes = minutesUntil(iso, now);
  return t('time.ends', minutes < 60 ? relative.format(minutes, 'minute') : relative.format(Math.round(minutes / 60), 'hour'));
}

/** "14:05" today, "12.12." before: the time a message carries. */
export function at(iso: string, now: number = Date.now()): string {
  if (!valid(iso)) return UNKNOWN;
  return sameDay(new Date(now), new Date(iso)) ? clock(iso) : day(iso);
}

/** "14:05" today, "12.12. 14:05" before: when something began, whatever range is shown. */
export function since(iso: string, now: number = Date.now()): string {
  if (!valid(iso)) return UNKNOWN;
  return sameDay(new Date(now), new Date(iso)) ? clock(iso) : `${day(iso)} ${clock(iso)}`;
}
