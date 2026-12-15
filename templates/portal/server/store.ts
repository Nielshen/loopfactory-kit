/**
 * Server-side state behind an opaque cookie: sign-in attempts, login flows
 * and console sessions. In memory, so it holds for one replica. Login flows
 * are changed in place and their steps are serialized in this process
 * (login.ts), so several replicas need more than a shared store with this
 * interface: sticky sessions, or a store that saves after every step plus
 * a lock per flow.
 */
export interface Store<T> {
  get(id: string): T | undefined;
  set(id: string, value: T): void;
  delete(id: string): void;
}

export function memoryStore<T>(ttlMs: number, now: () => number = Date.now, limit: number = 10_000): Store<T> {
  const entries = new Map<string, { value: T; expires: number }>();
  const sweep = () => {
    const at = now();
    for (const [id, entry] of entries) if (entry.expires <= at) entries.delete(id);
  };
  return {
    get(id) {
      const entry = entries.get(id);
      if (entry === undefined) return undefined;
      if (entry.expires <= now()) {
        entries.delete(id);
        return undefined;
      }
      return entry.value;
    },
    set(id, value) {
      if (entries.size >= limit) sweep();
      // Still full: the oldest goes, so a flood cannot grow memory without bound.
      if (entries.size >= limit) {
        const oldest = entries.keys().next();
        if (oldest.done !== true) entries.delete(oldest.value);
      }
      entries.set(id, { value, expires: now() + ttlMs });
    },
    delete(id) {
      entries.delete(id);
    },
  };
}
