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

/*
 * Drafts per channel, in `sessionStorage` (plan 4.5): what is typed and
 * not sent, and what was sent without an answer, outlive a reload and a
 * sign-in again in this tab, and nothing else. Storage that refuses
 * (private mode, full) keeps the text in the page only.
 */

const DRAFT = 'loopfactory.draft.';
const OUTBOX = 'loopfactory.outbox.';

function stored(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string | null): void {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch {
    // Refused: the text stays in the page.
  }
}

/** The channel's draft; empty when there is none. */
export function loadDraft(channel: string): string {
  return stored(DRAFT + channel) ?? '';
}

/** Keeps the draft; an empty one is dropped. */
export function saveDraft(channel: string, text: string): void {
  store(DRAFT + channel, text === '' ? null : text);
}

/** A message sent and not confirmed yet: its key is its id, the same on every retry. */
export interface Unsent {
  readonly key: string;
  readonly text: string;
  readonly replyTo?: string;
}

function isUnsent(value: unknown): value is Unsent {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v['key'] === 'string' && typeof v['text'] === 'string' && (v['replyTo'] === undefined || typeof v['replyTo'] === 'string');
}

/** The channel's messages that went out without an answer. */
export function loadUnsent(channel: string): Unsent[] {
  const raw = stored(OUTBOX + channel);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isUnsent) : [];
  } catch {
    return [];
  }
}

export function saveUnsent(channel: string, unsent: readonly Unsent[]): void {
  store(OUTBOX + channel, unsent.length === 0 ? null : JSON.stringify(unsent));
}
