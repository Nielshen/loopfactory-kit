/**
 * What this tab knows of the secrets set from it (`screens/admin/secrets.tsx`):
 * the send on its way, what became of the last one, the versions it was
 * told, and the places where the outcome is open. **Never a value:** its
 * types have no room for one, and no text of an answer is taken over.
 *
 * It lives above the page, so that leaving the page or a session that
 * expires during a send does not take the outcome away. In memory only,
 * for one person in one organisation (`ownerOf`): it is dropped once
 * the sign-out went through, in every tab, and as soon as a session names somebody else. A
 * send that was on its way then no longer writes here.
 *
 * It is part of the first page, which shows it beside the expired session;
 * how it changes is in `lib/secrets.ts`, which loads with the page.
 */
import type { Session } from '@/api/gen';
import type { SecretAnswer, SecretPlace } from './secrets';

/** A value sent: where to, and in place of which version. */
export interface SecretAttempt {
  readonly place: SecretPlace;
  /** The version the request named. */
  readonly named: number;
  /** Whether that version came from elsewhere than this tab's own sends: a person named it, or the list did. */
  readonly typed: boolean;
  /** Whether an attempt before it, for the same place, is still open. */
  readonly unclear: boolean;
}

export interface SecretOutcome extends SecretAttempt {
  readonly answer: SecretAnswer;
}

export interface SecretVersion {
  readonly place: SecretPlace;
  readonly version: number;
}

export interface SecretRecord {
  readonly sending: SecretAttempt | null;
  readonly outcome: SecretOutcome | null;
  /** By place: the version this tab was told when it set the value. */
  readonly versions: ReadonlyMap<string, SecretVersion>;
  /** By place: an attempt whose outcome is open, with the version it named. */
  readonly unclear: ReadonlyMap<string, SecretVersion>;
}

const NOTHING: SecretRecord = { sending: null, outcome: null, versions: new Map(), unclear: new Map() };

/** Whether the record has anything to show. */
export function holds(record: SecretRecord): boolean {
  return record.sending !== null || record.outcome !== null || record.versions.size > 0 || record.unclear.size > 0;
}

/** Whose record it is: a person in an organisation. */
export function ownerOf(session: Session): string {
  return JSON.stringify([session.user.id, session.organisation.id]);
}

export interface SecretLog {
  /** The record of `owner`; an empty one when it is somebody else's. */
  read(owner: string | undefined): SecretRecord;
  /** Writes to the record of `owner`, for as long as it is not dropped. */
  writer(owner: string): (update: (record: SecretRecord) => SecretRecord) => void;
  /** Drops the record unless it is that of `owner`. */
  keepOnly(owner: string): void;
  drop(): void;
  subscribe(listener: () => void): () => void;
}

export function createSecretLog(): SecretLog {
  let owner: string | null = null;
  let record = NOTHING;
  /** One more with each record dropped: a writer of an older one is void. */
  let life = 0;
  const listeners = new Set<() => void>();
  const become = (next: string | null): void => {
    owner = next;
    record = NOTHING;
    life += 1;
  };
  const tell = (): void => {
    for (const listener of listeners) listener();
  };
  const drop = (): void => {
    become(null);
    tell();
  };
  return {
    read: (who) => (who === owner ? record : NOTHING),
    writer(who) {
      if (who !== owner) become(who);
      const mine = life;
      return (update) => {
        if (mine !== life) return;
        record = update(record);
        tell();
      };
    },
    keepOnly(who) {
      if (owner !== null && who !== owner) drop();
    },
    drop,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
