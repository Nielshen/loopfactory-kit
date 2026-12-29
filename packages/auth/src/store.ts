/** Started sign-ins and sessions in the app's Postgres (`migrations/0001_auth.sql`). */
import type { Identity } from "./claims.ts";

/** Runs one statement with `$1`-style parameters. */
export interface SqlQueryable {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

/** The little this package needs from a Postgres client. PGlite fits as it is; the bun-app template's `Database` too. */
export interface SqlClient extends SqlQueryable {
  transaction<T>(run: (tx: SqlQueryable) => Promise<T>): Promise<T>;
}

export interface SignIn {
  readonly stateDigest: string;
  readonly browserDigest: string;
  readonly nonceDigest: string;
  readonly verifier: string;
  readonly host: string;
  readonly returnTo: string;
}

export interface StoredSession extends Identity {
  readonly signedInAt: Date;
}

export interface Limits {
  /** Names the issuer, the client and whose users come in. A session opened under another is nobody's. */
  readonly admission: string;
  readonly idleMs: number;
  readonly absoluteMs: number;
}

const SIGN_IN_MS = 10 * 60_000;
/** `seen_at` is written at most this often. A session so ends up to this much early, never late. */
const SEEN_STEP_MS = 60_000;

export class Store {
  constructor(
    private readonly sql: SqlClient,
    private readonly limits: Limits,
  ) {}

  /** Keeps a started sign-in, and drops those nobody finished. */
  async begin(signIn: SignIn, now: number): Promise<void> {
    await this.sql.query("DELETE FROM auth_sign_ins WHERE started_at <= $1", [ago(now, SIGN_IN_MS)]);
    await this.sql.query(
      "INSERT INTO auth_sign_ins (state_digest, browser_digest, nonce_digest, verifier, host, return_to, started_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [signIn.stateDigest, signIn.browserDigest, signIn.nonceDigest, signIn.verifier, signIn.host, signIn.returnTo, new Date(now)],
    );
  }

  /** Takes a started sign-in: whoever comes second, or too late, finds nothing. */
  async take(stateDigest: string, now: number): Promise<SignIn | undefined> {
    const { rows } = await this.sql.query<{ browser_digest: string; nonce_digest: string; verifier: string; host: string; return_to: string; live: boolean }>(
      "DELETE FROM auth_sign_ins WHERE state_digest = $1 RETURNING browser_digest, nonce_digest, verifier, host, return_to, started_at > $2 AS live",
      [stateDigest, ago(now, SIGN_IN_MS)],
    );
    const row = rows[0];
    if (row === undefined || !row.live) return undefined;
    return { stateDigest, browserDigest: row.browser_digest, nonceDigest: row.nonce_digest, verifier: row.verifier, host: row.host, returnTo: row.return_to };
  }

  /** A new session. The one this browser had ends with it, and those that ran out are dropped. */
  async open(idDigest: string, identity: Identity, before: string | undefined, now: number): Promise<void> {
    await this.sql.transaction(async (tx) => {
      await this.drop(tx, before, now);
      await tx.query(
        // Through text: a client that knows the column's type may encode the JSON a second time.
        "INSERT INTO auth_sessions (id_digest, user_id, name, organisation, roles, signed_in_at, seen_at, admission) VALUES ($1, $2, $3, $4, $5::text::jsonb, $6, $6, $7)",
        [idDigest, identity.userId, identity.name, identity.organisation ?? null, JSON.stringify(identity.roles), new Date(now), this.limits.admission],
      );
    });
  }

  /**
   * A new session for a user of `auth_users`, with the name and roles of now;
   * undefined if the account was disabled or its password changed since
   * `version` was read. The lock on the row makes a reset that runs at the same
   * time come before, and count here, or after, and end this session too.
   */
  async openOwn(idDigest: string, userId: string, version: number, before: string | undefined, now: number): Promise<{ name: string; roles: string[] } | undefined> {
    return this.sql.transaction(async (tx) => {
      // First the user, then the sessions, as a reset does: else the two could wait for each other.
      const { rows } = await tx.query<{ name: string; roles: string }>(
        `WITH allowed AS (
           SELECT id, name, roles FROM auth_users
           WHERE id = $2 AND credential_version = $3 AND disabled_at IS NULL
           FOR SHARE
         )
         INSERT INTO auth_sessions (id_digest, user_id, name, roles, signed_in_at, seen_at, admission)
         SELECT $1::text, id, name, roles, $4::timestamptz, $4::timestamptz, $5::text FROM allowed
         RETURNING name, roles::text AS roles`,
        [idDigest, userId, version, new Date(now), this.limits.admission],
      );
      const row = rows[0];
      if (row === undefined) return undefined;
      await this.drop(tx, before, now);
      return { name: row.name, roles: JSON.parse(row.roles) as string[] };
    });
  }

  /** The session, if it is within both limits; and notes that it was used. */
  async find(idDigest: string, now: number): Promise<StoredSession | undefined> {
    const { rows } = await this.sql.query<{ user_id: string; name: string; organisation: string | null; roles: string; signed_in_at: Date | string; stale: boolean }>(
      "SELECT user_id, name, organisation, roles::text AS roles, signed_in_at, seen_at <= $4 AS stale FROM auth_sessions WHERE id_digest = $1 AND seen_at > $2 AND signed_in_at > $3 AND admission = $5",
      [idDigest, ...this.edges(now), ago(now, Math.min(SEEN_STEP_MS, this.limits.idleMs / 10)), this.limits.admission],
    );
    const row = rows[0];
    if (row === undefined) return undefined;
    if (row.stale) await this.sql.query("UPDATE auth_sessions SET seen_at = $2 WHERE id_digest = $1 AND seen_at < $2", [idDigest, new Date(now)]);
    return {
      userId: row.user_id,
      name: row.name,
      ...(row.organisation === null ? {} : { organisation: row.organisation }),
      roles: JSON.parse(row.roles) as string[],
      signedInAt: new Date(row.signed_in_at),
    };
  }

  /** Ends one session; answers whose it was. */
  async close(idDigest: string): Promise<string | undefined> {
    const { rows } = await this.sql.query<{ user_id: string }>("DELETE FROM auth_sessions WHERE id_digest = $1 RETURNING user_id", [idDigest]);
    return rows[0]?.user_id;
  }

  /** Ends every session of a user; answers how many there were. */
  async closeAllOf(userId: string): Promise<number> {
    const { rows } = await this.sql.query("DELETE FROM auth_sessions WHERE user_id = $1 RETURNING id_digest", [userId]);
    return rows.length;
  }

  /** Ends the session this browser had, and drops those that ran out. */
  private async drop(tx: SqlQueryable, before: string | undefined, now: number): Promise<void> {
    await tx.query("DELETE FROM auth_sessions WHERE id_digest = $1 OR seen_at <= $2 OR signed_in_at <= $3", [before ?? "", ...this.edges(now)]);
  }

  /** What a session must be younger than: last seen, and signed in. */
  private edges(now: number): [Date, Date] {
    return [ago(now, this.limits.idleMs), ago(now, this.limits.absoluteMs)];
  }
}

const ago = (now: number, ms: number) => new Date(now - ms);
