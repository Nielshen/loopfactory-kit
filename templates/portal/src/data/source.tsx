import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { BallAction, ConsoleSource } from './contracts';

interface SourceState {
  readonly source: ConsoleSource;
  /** Bumped after every write, so every view reloads. */
  readonly revision: number;
  readonly bump: () => void;
}

const SourceContext = createContext<SourceState | null>(null);

export function SourceProvider({ source, children }: { source: ConsoleSource; children: ReactNode }) {
  const [revision, setRevision] = useState(0);
  const bump = useCallback(() => setRevision((r) => r + 1), []);
  const value = useMemo(() => ({ source, revision, bump }), [source, revision, bump]);
  return <SourceContext.Provider value={value}>{children}</SourceContext.Provider>;
}

function useSourceState(): SourceState {
  const state = useContext(SourceContext);
  if (state === null) throw new Error('the console needs a <SourceProvider>');
  return state;
}

/**
 * Loads one value from the source; `undefined` until it arrives. `key` names
 * what `load` reads (it is a fresh closure each render), so a new key reloads.
 */
export function useLoad<T>(load: (source: ConsoleSource) => Promise<T>, key: string = ''): T | undefined {
  const { source, revision } = useSourceState();
  const stamp = `${key}#${revision}`;
  const [state, setState] = useState<{ stamp: string; value: T } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void load(source).then((value) => {
      if (live) setState({ stamp, value });
    });
    return () => {
      live = false;
    };
  }, [source, stamp]);
  // Keep showing the last value while a write reloads it.
  return state === undefined || !state.stamp.startsWith(`${key}#`) ? undefined : state.value;
}

/** Acts on a ball item, or undoes it, and reloads every view. */
export function useBallActions() {
  const { source, bump } = useSourceState();
  return useMemo(
    () => ({
      act: async (id: string, action: BallAction) => {
        await source.act(id, action);
        bump();
      },
      reopen: async (id: string) => {
        await source.reopen(id);
        bump();
      },
    }),
    [source, bump],
  );
}
