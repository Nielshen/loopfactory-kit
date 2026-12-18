import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { BallAction, ConsoleSource, Outgoing, Session } from './contracts';
import { can, type Capability } from '@/lib/roles';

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

/** The signed-in session; `undefined` until it arrives. */
export function useSession(): Session | undefined {
  return useLoad((s) => s.session(), 'session');
}

/**
 * What the session may see, for hiding what a role cannot use. Until the
 * session arrives nothing is allowed, so nothing flashes up and disappears.
 */
export function useCan(): (capability: Capability) => boolean {
  const session = useSession();
  return (capability) => can(session, capability);
}

/** The files part of the source: its endpoints and its uploader. */
export function useFilesSource(): Pick<ConsoleSource, 'files' | 'uploader'> {
  const { source } = useSourceState();
  return useMemo(() => ({ files: source.files, uploader: source.uploader }), [source]);
}

/** Every write to the source; each one reloads every view. */
export function useActions() {
  const { source, bump } = useSourceState();
  return useMemo(() => {
    const write =
      <A extends unknown[]>(call: (...args: A) => Promise<void>) =>
      async (...args: A) => {
        await call(...args);
        bump();
      };
    return {
      act: write((id: string, action: BallAction, choice?: string) => source.act(id, action, choice)),
      reopen: write((id: string) => source.reopen(id)),
      respond: write((targetId: string, response: string | null) => source.respond(targetId, response)),
      send: write((channelId: string, message: Outgoing) => source.send(channelId, message)),
      shareWithAll: write((projectId: string, itemId: string) => source.shareWithAll(projectId, itemId)),
    };
  }, [source, bump]);
}
