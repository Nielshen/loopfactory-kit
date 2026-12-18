/** How many characters differ between two texts, ignoring the common start and end. */
export function changedChars(a: string, b: string): number {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return Math.max(a.length, b.length) - start - end;
}

/** Sent largely unedited: the message carries "mit KI-Hilfe". */
export function largelyUnedited(sent: string, suggested: string): boolean {
  return suggested.length > 0 && changedChars(sent, suggested) / suggested.length < 0.2;
}

/** "unverändert", "leicht bearbeitet" or "bearbeitet". */
export function editHint(text: string, suggested: string): string {
  if (changedChars(text, suggested) === 0) return 'unverändert';
  return largelyUnedited(text, suggested) ? 'leicht bearbeitet' : 'bearbeitet';
}
