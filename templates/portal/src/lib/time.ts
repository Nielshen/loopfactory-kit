const MIN = 60_000;

/** "vor 12 min", "vor 3 h", "gestern", "vor 4 T": how long ago `iso` was. */
export function ago(iso: string, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / MIN));
  if (minutes < 60) return `vor ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `vor ${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'gestern' : `vor ${days} T`;
}

/** Minutes until `iso`, never negative. */
export function minutesUntil(iso: string, now: number = Date.now()): number {
  return Math.max(0, Math.round((Date.parse(iso) - now) / MIN));
}

/** "endet in 45 min", "endet in 5 h". */
export function endsIn(iso: string, now: number = Date.now()): string {
  const minutes = minutesUntil(iso, now);
  return minutes < 60 ? `endet in ${minutes} min` : `endet in ${Math.round(minutes / 60)} h`;
}

export function money(amount: number, currency: string): string {
  return new Intl.NumberFormat('de-DE', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
}
