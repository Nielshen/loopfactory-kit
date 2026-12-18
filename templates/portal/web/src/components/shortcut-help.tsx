/**
 * The `?` overview: the rows of the key map that work where the user is,
 * grouped, each with its keys as caps for the eye and as words for a
 * screen reader. Loaded on first use by `shortcuts.tsx`.
 */
import { useEffect, useRef, useState } from 'react';
import { isApple, KEYMAP, keyCaps, keysText, type KeyGroup, type KeyId, type KeyRow, type Keys } from '@/lib/keys';
import { Icon } from './icons';

function Caps({ row, apple }: { row: KeyRow; apple: boolean }) {
  if (row.id === 'answer') {
    return (
      <>
        <kbd className="key-cap">1</kbd>
        <span className="text-muted-foreground">…</span>
        <kbd className="key-cap">9</kbd>
      </>
    );
  }
  return (
    <>
      {row.keys.map((keys) => (
        <span key={keys} className="inline-flex items-center gap-1">
          {keyCaps(keys, apple).map((cap, i) => (
            <kbd key={`${cap}-${i}`} className="key-cap">
              {cap}
            </kbd>
          ))}
        </span>
      ))}
    </>
  );
}

const GROUPS: readonly KeyGroup[] = ['Überall', 'In Listen', 'Im Projekt'];

/** The rows that work here: bound now, or handled by the focused element alongside a bound row. */
export function availableRows(bound: ReadonlySet<KeyId>): KeyRow[] {
  return KEYMAP.filter((row) => (row.native === undefined ? bound.has(row.id) : row.native === true || bound.has(row.native)));
}

export function ShortcutHelp({ keys, enabled, onClose }: { keys: Keys; enabled: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [bound, setBound] = useState(() => keys.bound());
  useEffect(() => keys.subscribe(() => setBound(keys.bound())), [keys]);
  const apple = isApple();
  // Read while rendering: the close button's autoFocus moves focus before any effect runs.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) element.showModal();
    return () => {
      if (element?.open) element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);
  const rows = availableRows(bound);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="lf-keys-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        }
      }}
      className="m-auto w-[min(560px,calc(100vw-24px))] rounded-[var(--radius-card)] border-0 bg-popover p-0 text-popover-foreground shadow-[var(--shadow-popover)] outline outline-1 -outline-offset-1 outline-border backdrop:bg-foreground/25"
    >
      <div className="flex items-center gap-3 border-b border-border px-5 py-3.5">
        <h2 id="lf-keys-title" className="m-0 flex-1 text-[17px] font-[650]">
          Tastenkürzel
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Schließen"
          autoFocus
          className="flex size-9 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-foreground hover:bg-muted"
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="flex max-h-[70vh] flex-col gap-4 overflow-auto px-5 pb-5 pt-3">
        {GROUPS.map((group) => {
          const inGroup = rows.filter((row) => row.group === group);
          if (inGroup.length === 0) return null;
          return (
            <section key={group} aria-labelledby={`lf-keys-${group}`}>
              <h3 id={`lf-keys-${group}`} className="m-0 pb-1.5 text-xs font-bold text-muted-foreground">
                {group}
              </h3>
              <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 text-sm">
                {inGroup.map((row) => (
                  <div key={row.id} className="contents">
                    <dt className="m-0">{row.does}</dt>
                    <dd className="m-0 flex items-center justify-end gap-1.5">
                      <span className="sr-only">{keysText(row, apple)}</span>
                      <span aria-hidden="true" className="flex items-center gap-1.5">
                        <Caps row={row} apple={apple} />
                      </span>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}
        <p className="m-0 text-xs text-muted-foreground">
          {enabled
            ? 'Einzelne Tasten wirken nicht, solange ein Textfeld den Fokus hat. Im Kontomenü lassen sie sich abschalten.'
            : 'Einzelne Tasten sind im Kontomenü abgeschaltet; nur die Palette mit Modifikator wirkt.'}
        </p>
      </div>
    </dialog>
  );
}

export default ShortcutHelp;
