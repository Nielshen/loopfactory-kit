/**
 * The key map in React: one engine per console, one `keydown` listener on
 * the window, `useShortcut` for a screen to bind a row of the map while it
 * is mounted, the switch for single keys, and the `?` overview, which
 * lists only what works where the user is.
 */
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createKeys, storedShortcuts, storeShortcuts, type KeyHandler, type KeyId, type Keys } from '@/lib/keys';

// The overview is a chunk of its own: it loads on the first `?`.
const ShortcutHelp = lazy(() => import('./shortcut-help'));

interface ShortcutsValue {
  readonly keys: Keys;
  readonly enabled: boolean;
  readonly setEnabled: (on: boolean) => void;
  readonly openHelp: () => void;
}

const ShortcutsContext = createContext<ShortcutsValue | null>(null);

function useShortcutsValue(): ShortcutsValue {
  const value = useContext(ShortcutsContext);
  if (value === null) throw new Error('shortcuts need a <ShortcutsProvider>');
  return value;
}

/** Binds a row of the key map while the component is mounted and `active` holds. */
export function useShortcut(id: KeyId, run: KeyHandler, active = true): void {
  const { keys } = useShortcutsValue();
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => (active ? keys.bind(id, (key) => latest.current(key)) : undefined), [keys, id, active]);
}

/** The account menu's switch for single-key shortcuts, and the overview. */
export function useShortcutSettings(): { enabled: boolean; setEnabled: (on: boolean) => void; openHelp: () => void } {
  const { enabled, setEnabled, openHelp } = useShortcutsValue();
  return { enabled, setEnabled, openHelp };
}

/**
 * Holds the engine and the window's `keydown` listener, binds `?` to the
 * overview and renders it while it is open.
 */
export function ShortcutsProvider({ children }: { children?: ReactNode }) {
  const [enabled, setEnabledState] = useState(storedShortcuts);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const keys = useMemo(() => createKeys({ enabled: () => enabledRef.current }), []);
  const [help, setHelp] = useState(false);
  const setEnabled = useCallback((on: boolean) => {
    storeShortcuts(on);
    setEnabledState(on);
  }, []);
  const openHelp = useCallback(() => setHelp(true), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      keys.handle(event);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keys]);
  useEffect(() => keys.bind('help', () => setHelp(true)), [keys]);
  const value = useMemo(() => ({ keys, enabled, setEnabled, openHelp }), [keys, enabled, setEnabled, openHelp]);
  return (
    <ShortcutsContext.Provider value={value}>
      {children}
      {help && (
        <Suspense fallback={null}>
          <ShortcutHelp keys={keys} enabled={enabled} onClose={() => setHelp(false)} />
        </Suspense>
      )}
    </ShortcutsContext.Provider>
  );
}
