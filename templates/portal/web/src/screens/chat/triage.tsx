/**
 * Keyboard triage (plan 3.3), for Offen and a channel: `j` and `k` move
 * focus through the rows of a list, and the row that holds the focus is
 * the one `e`, `i`, `1` … `9`, `z` and `r` act on. A row is an element
 * with `data-row`; an Offen item's row also names its item in `data-item`.
 * Focus is the selection, so a screen reader hears the row, a pointer
 * that clicks a button in a row selects it too, and there is no second
 * state to keep in step.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { useShortcut } from '@/components/shortcuts';

const ROW = '[data-row]';

function rowsOf(root: HTMLElement | null): HTMLElement[] {
  return root === null ? [] : [...root.querySelectorAll<HTMLElement>(ROW)];
}

/** The row of `root` that holds the focus, or `null`. */
export function focusedRow(root: HTMLElement | null): HTMLElement | null {
  const active = document.activeElement;
  if (root === null || active === null || !root.contains(active)) return null;
  return active.closest<HTMLElement>(ROW);
}

/** The item of the focused row, by `data-item`. */
export function focusedItem(root: HTMLElement | null): string | undefined {
  return focusedRow(root)?.dataset['item'];
}

function show(row: HTMLElement): void {
  row.focus();
  // `nearest` keeps scroll-padding, so the sticky parts do not cover it (WCAG 2.4.11).
  if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
}

/** Focuses the next (`1`) or previous (`-1`) row; from outside the list, the first or the last. */
export function moveRow(root: HTMLElement | null, step: 1 | -1): void {
  const rows = rowsOf(root);
  if (rows.length === 0) return;
  const at = rows.findIndex((row) => row.contains(document.activeElement));
  const next = at < 0 ? (step === 1 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + step));
  const row = rows[next];
  if (row !== undefined) show(row);
}

/** Binds `j` and `k` to the rows of `root` while `active` holds. */
export function useRowKeys(root: RefObject<HTMLElement | null>, active = true): void {
  useShortcut('next', () => moveRow(root.current, 1), active);
  useShortcut('prev', () => moveRow(root.current, -1), active);
}

/**
 * Keeps the focus in the list when its row leaves: `leaving(id)` before an
 * action notes the neighbour of the item's row (the next, else the
 * previous) if the focus is in that row; after the render that took the
 * row out, the neighbour gets the focus, or the list's root when it was
 * the last row. `returning(id)` puts the focus on an item once it is back
 * (Rückgängig); `forget()` drops either wish.
 */
export interface FocusKeeper {
  leaving(id: string): void;
  returning(id: string): void;
  forget(): void;
}

export function useFocusKeeper(root: RefObject<HTMLElement | null>): FocusKeeper {
  const target = useRef<{ id: string | undefined; whenGone?: string } | null>(null);
  useLayoutEffect(() => {
    const wanted = target.current;
    const list = root.current;
    if (wanted === null || list === null) return;
    const find = (id: string | undefined) => rowsOf(list).find((row) => id !== undefined && row.dataset['item'] === id) ?? null;
    if (wanted.whenGone !== undefined) {
      // Not gone yet (the write is on its way, or it failed and the row is back): wait.
      if (find(wanted.whenGone) !== null) return;
      target.current = null;
      const next = find(wanted.id);
      if (next !== null) show(next);
      else list.focus({ preventScroll: true });
      return;
    }
    const back = find(wanted.id);
    if (back !== null) {
      target.current = null;
      show(back);
    }
  });
  const leaving = useCallback(
    (id: string) => {
      const rows = rowsOf(root.current);
      const at = rows.findIndex((row) => row.dataset['item'] === id);
      const row = rows[at];
      if (row === undefined || !row.contains(document.activeElement)) return;
      const neighbour = rows[at + 1] ?? rows[at - 1];
      target.current = { id: neighbour?.dataset['item'], whenGone: id };
    },
    [root],
  );
  const returning = useCallback((id: string) => {
    target.current = { id };
  }, []);
  const forget = useCallback(() => {
    target.current = null;
  }, []);
  return useMemo(() => ({ leaving, returning, forget }), [leaving, returning, forget]);
}
