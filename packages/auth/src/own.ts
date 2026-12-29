/**
 * Portable end-user authentication backed solely by the app's own Postgres
 * (`migrations/0001_auth.sql` + `migrations/0002_own_users.sql`).
 *
 * For the users of an app's own, whom the platform does not know:
 * - Argon2id password hashing via `Bun.password`, with timing-safe dummy
 *   verification so unknown emails cannot be enumerated by response time.
 * - Single-use SHA-256-hashed tokens for password resets, magic links and
 *   email verification.
 * - Reuses the hardened `__Host-session` cookie, `auth_sessions` store and
 *   strict `Origin` / `Sec-Fetch-Site` checks of `@loopfactory/auth`.
 * - Zero dependency on Zitadel or any external IdP: a `pg_dump` migrates every
 *   end-user account seamlessly on exit.
 */
import { randomUUID } from "node:crypto";
import type { Session } from "./auth.ts";
import { MAX_ABSOLUTE_MINUTES, MAX_IDLE_MINUTES } from "./config.ts";
import { AuthError } from "./errors.ts";
import { cookie, hostOf, isFromOwnPage, isUnsafe, SESSION_COOKIE, setCookie } from "./http.ts";
import { type SqlClient, type SqlQueryable, Store } from "./store.ts";
import { digest, isToken, randomToken } from "./token.ts";

const MINUTE = 60_000;
const DEFAULT_IDLE_MS = 60 * MINUTE;
const DEFAULT_ABSOLUTE_MS = 12 * 60 * MINUTE;
const DEFAULT_TOKEN_TTL_MS = 15 * MINUTE;
const DEFAULT_MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 1024;
const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 200;
const EMAIL_SHAPE = /^[^\s\p{Cc}@]+@[^\s\p{Cc}@]+\.[^\s\p{Cc}@]+$/u;
/** Each takes 64 MiB: with one for every sign-in under way anybody could use up the app's memory. */
const HASHES_AT_ONCE = 2;
/** The last of them waits a few seconds; whoever comes after is refused at once. */
const HASHES_WAITING = 32;

export type OwnTokenPurpose = "reset" | "magic" | "verify";

export interface OwnUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly roles: readonly string[];
  readonly emailVerified: boolean;
  /** Counts the changes of the password: `createSession` takes no user from before one. */
  readonly credentialVersion: number;
}

export interface OwnAuthConfig {
  /** Hostnames serving this app (used for strict Origin / CSRF validation). */
  readonly hosts: readonly string[];
  /**
   * The app sends mail, so an email can be verified (default). Then a password
   * lets nobody in before it is: somebody may have registered another person's
   * address. Only an app that sends none sets this to false.
   */
  readonly sendsMail?: boolean;
  /** Idle session timeout in ms (default 60 min, max `MAX_IDLE_MINUTES`). */
  readonly idleMs?: number;
  /** Absolute session lifetime in ms (default 12 h, max `MAX_ABSOLUTE_MINUTES`). */
  readonly absoluteMs?: number;
  /** Minimum password length (default 12). */
  readonly minPasswordLength?: number;
  /** Single-use token lifetime in ms (default 15 min). */
  readonly tokenTtlMs?: number;
}

export interface OwnAuthOptions {
  readonly config: OwnAuthConfig;
  readonly sql: SqlClient;
  readonly now?: () => number;
  /** Override password hashing (defaults to Bun Argon2id). */
  readonly hashPassword?: (password: string) => Promise<string>;
  /** Override password verification (defaults to Bun Argon2id). */
  readonly verifyPassword?: (password: string, hash: string) => Promise<boolean>;
}

export type RegisterResult =
  | { readonly ok: true; readonly user: OwnUser }
  | { readonly ok: false; readonly reason: "invalid_email" | "invalid_name" | "weak_password" | "email_taken" };

export type ResetPasswordResult =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly reason: "invalid_token" | "weak_password" };

/** What checks or sets a password throws `AuthError` with `busy` (503) when too many wait for that already. */
export interface OwnAuth {
  /**
   * Registers a new end-user with an Argon2id password hash. The roles stand
   * apart from `input`, which may be a request's body: nobody gives themselves one.
   */
  register(input: { readonly email: string; readonly password: string; readonly name: string }, roles?: readonly string[]): Promise<RegisterResult>;
  /** Verifies email + password with constant-time dummy hashing for unknown/disabled accounts. Nobody with an unverified email, unless `sendsMail` is false. */
  authenticate(email: string, password: string): Promise<OwnUser | undefined>;
  /** Opens a session for a user `authenticate` or `consumeToken` gave, not one fresh from `register`, whose email is unverified. Stores it in Postgres and returns the `__Host-session` Set-Cookie header; undefined if the password was changed or the account disabled since: the sign-in failed. */
  createSession(user: OwnUser, request?: Request): Promise<{ readonly session: Session; readonly setCookie: string } | undefined>;
  /** Resolves the caller's session, with the account's roles of now. Strict Origin/CSRF checks on unsafe requests. */
  session(request: Request): Promise<Session | undefined>;
  /** Ends the current session. Only for a page of the app, whatever the method: else there is no `setCookie`, and nothing happens. */
  signOut(request: Request): Promise<{ readonly cleared: boolean; readonly setCookie?: string }>;
  /** Issues a single-use token (stored as SHA-256 only) for an active user by email. */
  issueToken(email: string, purpose: OwnTokenPurpose): Promise<{ readonly token: string; readonly user: OwnUser; readonly expiresAt: Date } | undefined>;
  /**
   * Atomically consumes a single-use token if valid and unexpired. A `magic` one
   * verifies the email, unless `sendsMail` is false. If it was unverified, a
   * password and sessions from before end: somebody else may have registered the address.
   */
  consumeToken(token: string, purpose: OwnTokenPurpose): Promise<OwnUser | undefined>;
  /** Consumes a `reset` token, updates the password hash and revokes all active sessions and all other tokens. Verifies the email too, for the token came by mail, unless `sendsMail` is false. */
  resetPassword(token: string, newPassword: string): Promise<ResetPasswordResult>;
  /** Marks a user's email as verified by consuming a `verify` token. */
  verifyEmail(token: string): Promise<OwnUser | undefined>;
  /** Disables an account and revokes all its active sessions atomically. */
  disableUser(userId: string): Promise<boolean>;
  /** Revokes every active session of a user. */
  revokeSessions(userId: string): Promise<number>;
}

const defaultHash = (password: string): Promise<string> => Bun.password.hash(password, { algorithm: "argon2id" });
const defaultVerify = (password: string, hash: string): Promise<boolean> => Bun.password.verify(password, hash);

/** Creates a portable Postgres end-user authenticator. */
export function createOwnAuth(options: OwnAuthOptions): OwnAuth {
  const hosts = options.config.hosts.map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (hosts.length === 0) throw new Error("own auth requires at least one host in config.hosts");
  const sendsMail = options.config.sendsMail ?? true;
  const idleMs = options.config.idleMs ?? DEFAULT_IDLE_MS;
  const absoluteMs = options.config.absoluteMs ?? DEFAULT_ABSOLUTE_MS;
  if (idleMs <= 0 || idleMs > MAX_IDLE_MINUTES * MINUTE) {
    throw new Error(`idleMs must be between 1 and ${MAX_IDLE_MINUTES * MINUTE}`);
  }
  if (absoluteMs <= 0 || absoluteMs > MAX_ABSOLUTE_MINUTES * MINUTE || absoluteMs < idleMs) {
    throw new Error(`absoluteMs must be between idleMs and ${MAX_ABSOLUTE_MINUTES * MINUTE}`);
  }
  const minPasswordLength = options.config.minPasswordLength ?? DEFAULT_MIN_PASSWORD_LENGTH;
  if (!Number.isInteger(minPasswordLength) || minPasswordLength < 8 || minPasswordLength > 128) {
    throw new Error("minPasswordLength must be an integer between 8 and 128");
  }
  const tokenTtlMs = options.config.tokenTtlMs ?? DEFAULT_TOKEN_TTL_MS;
  if (tokenTtlMs <= 0 || tokenTtlMs > 24 * 60 * MINUTE) {
    throw new Error("tokenTtlMs must be positive and at most 24 hours");
  }

  const now = options.now ?? Date.now;
  const inTurn = queue(HASHES_AT_ONCE, HASHES_WAITING);
  const hashPassword = (password: string) => inTurn(() => (options.hashPassword ?? defaultHash)(password));
  const verifyPassword = (password: string, hash: string) => inTurn(() => (options.verifyPassword ?? defaultVerify)(password, hash));
  const admission = digest(`own-users:v1:${hosts.toSorted().join(",")}`);
  const store = new Store(options.sql, { admission, idleMs, absoluteMs });

  // Lazily computed once per instance so unknown-email authentication performs
  // the exact same cryptographic work as a real password check.
  let dummyHashPromise: Promise<string> | undefined;
  const getDummyHash = (): Promise<string> => {
    dummyHashPromise ??= hashPassword(`dummy-${randomToken()}`).catch((error: unknown) => {
      // The next one tries again.
      dummyHashPromise = undefined;
      throw error;
    });
    return dummyHashPromise;
  };
  /** The work of a check, for nothing. Refused as a real one when too many wait, or that would tell who has an account. */
  const verifyNothing = (password: string, dummyHash: string): Promise<unknown> =>
    verifyPassword(password, dummyHash).catch((error: unknown) => {
      if (error instanceof AuthError) throw error;
    });

  const validPassword = (password: string): boolean => password.length >= minPasswordLength && password.length <= MAX_PASSWORD_LENGTH;

  return {
    async register(input, givenRoles = ["user"]) {
      const email = normalizeEmail(input.email);
      if (email === undefined) return { ok: false, reason: "invalid_email" };
      const name = input.name.trim();
      if (name === "" || name.length > MAX_NAME_LENGTH || /\p{Cc}/u.test(name)) return { ok: false, reason: "invalid_name" };
      if (!validPassword(input.password)) return { ok: false, reason: "weak_password" };

      const roles = [...new Set(givenRoles.map((r) => r.trim()).filter(Boolean))];
      const id = randomUUID();
      const passwordHash = await hashPassword(input.password);
      const stamp = new Date(now());

      const { rows } = await options.sql.query<UserRow>(
        `INSERT INTO auth_users (id, email, name, password_hash, roles, email_verified, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5::text::jsonb, false, $6, $6)
         ON CONFLICT (email) DO NOTHING
         RETURNING ${USER_COLUMNS}`,
        [id, email, name, passwordHash, JSON.stringify(roles), stamp],
      );
      const row = rows[0];
      if (row === undefined) return { ok: false, reason: "email_taken" };
      return { ok: true, user: toOwnUser(row) };
    },

    async authenticate(emailInput, password) {
      const email = normalizeEmail(emailInput);
      // Before anything is known: made only for an unknown email, the first one would take twice as long.
      const dummyHash = await getDummyHash();
      if (email === undefined || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
        await verifyNothing("invalid", dummyHash);
        return undefined;
      }
      const { rows } = await options.sql.query<UserRow & { password_hash: string | null; disabled_at: Date | string | null }>(
        `SELECT ${USER_COLUMNS}, password_hash, disabled_at FROM auth_users WHERE email = $1`,
        [email],
      );
      const row = rows[0];
      if (row === undefined || row.disabled_at !== null || row.password_hash === null) {
        await verifyNothing(password, dummyHash);
        return undefined;
      }
      const ok = await verifyPassword(password, row.password_hash);
      return ok && (row.email_verified || !sendsMail) ? toOwnUser(row) : undefined;
    },

    async createSession(user, request) {
      const raw = randomToken();
      const before = request === undefined ? undefined : cookie(request, SESSION_COOKIE);
      const stamp = now();
      const opened = await store.openOwn(digest(raw), user.id, user.credentialVersion, before === undefined ? undefined : digest(before), stamp);
      if (opened === undefined) return undefined;
      return {
        session: {
          user: { id: user.id, name: opened.name },
          roles: opened.roles,
          how: "cookie",
          signedInAt: new Date(stamp),
        },
        setCookie: setCookie(SESSION_COOKIE, raw, absoluteMs),
      };
    },

    async session(request) {
      const host = hostOf(request, hosts);
      if (host === undefined) return undefined;
      if (isUnsafe(request) && !isFromOwnPage(request, host)) return undefined;
      const raw = cookie(request, SESSION_COOKIE);
      if (raw === undefined) return undefined;
      const found = await store.find(digest(raw), now());
      if (found === undefined) return undefined;
      // As of now, not of the sign-in: a disabled user, or a role taken away, counts at once.
      const { rows } = await options.sql.query<{ roles: string }>(
        "SELECT roles::text AS roles FROM auth_users WHERE id = $1 AND disabled_at IS NULL",
        [found.userId],
      );
      const row = rows[0];
      if (row === undefined) return undefined;
      return {
        user: { id: found.userId, name: found.name },
        roles: JSON.parse(row.roles) as string[],
        how: "cookie",
        signedInAt: found.signedInAt,
      };
    },

    async signOut(request) {
      const host = hostOf(request, hosts);
      // For a GET too: a link or an image on another page must not sign anybody out.
      if (host === undefined || !isFromOwnPage(request, host)) return { cleared: false };
      const raw = cookie(request, SESSION_COOKIE);
      const closed = raw === undefined ? undefined : await store.close(digest(raw));
      return { cleared: closed !== undefined, setCookie: setCookie(SESSION_COOKIE, "", 0) };
    },

    async issueToken(emailInput, purpose) {
      const email = normalizeEmail(emailInput);
      if (email === undefined) return undefined;
      const { rows } = await options.sql.query<UserRow & { disabled_at: Date | string | null }>(
        `SELECT ${USER_COLUMNS}, disabled_at FROM auth_users WHERE email = $1`,
        [email],
      );
      const row = rows[0];
      if (row === undefined || row.disabled_at !== null) return undefined;
      const stamp = now();
      const expiresAt = new Date(stamp + tokenTtlMs);
      const raw = randomToken();
      await options.sql.query("DELETE FROM auth_tokens WHERE expires_at <= $1", [new Date(stamp)]);
      await options.sql.query(
        "INSERT INTO auth_tokens (token_digest, user_id, purpose, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)",
        [digest(raw), row.id, purpose, expiresAt, new Date(stamp)],
      );
      return { token: raw, user: toOwnUser(row), expiresAt };
    },

    async consumeToken(raw, purpose) {
      if (!isToken(raw)) return undefined;
      const stamp = new Date(now());
      return options.sql.transaction(async (tx) => {
        const userId = await takeToken(tx, raw, purpose, stamp);
        if (userId === undefined) return undefined;
        if (purpose === "magic" && sendsMail) {
          const claimed = await tx.query(
            `UPDATE auth_users
             SET email_verified = true, password_hash = NULL, credential_version = credential_version + 1, updated_at = $2
             WHERE id = $1 AND NOT email_verified AND disabled_at IS NULL
             RETURNING id`,
            [userId, stamp],
          );
          if (claimed.rows.length > 0) await tx.query("DELETE FROM auth_sessions WHERE user_id = $1", [userId]);
        }
        const { rows } = await tx.query<UserRow>(`SELECT ${USER_COLUMNS} FROM auth_users WHERE id = $1 AND disabled_at IS NULL`, [userId]);
        return rows[0] === undefined ? undefined : toOwnUser(rows[0]);
      });
    },

    async resetPassword(raw, newPassword) {
      if (!validPassword(newPassword)) return { ok: false, reason: "weak_password" };
      if (!isToken(raw)) return { ok: false, reason: "invalid_token" };
      const stamp = new Date(now());
      const newHash = await hashPassword(newPassword);
      const userId = await options.sql.transaction(async (tx) => {
        const taken = await takeToken(tx, raw, "reset", stamp);
        if (taken === undefined) return undefined;
        const updated = await tx.query<{ id: string }>(
          "UPDATE auth_users SET password_hash = $2, credential_version = credential_version + 1, updated_at = $3, email_verified = email_verified OR $4 WHERE id = $1 AND disabled_at IS NULL RETURNING id",
          [taken, newHash, stamp, sendsMail],
        );
        if (updated.rows[0] === undefined) return undefined;
        await tx.query("DELETE FROM auth_sessions WHERE user_id = $1", [taken]);
        // Whoever read the mailbox before may hold another one.
        await tx.query("DELETE FROM auth_tokens WHERE user_id = $1", [taken]);
        return taken;
      });
      return userId === undefined ? { ok: false, reason: "invalid_token" } : { ok: true, userId };
    },

    async verifyEmail(raw) {
      if (!isToken(raw)) return undefined;
      const stamp = new Date(now());
      return options.sql.transaction(async (tx) => {
        const taken = await takeToken(tx, raw, "verify", stamp);
        if (taken === undefined) return undefined;
        const updated = await tx.query<UserRow>(
          `UPDATE auth_users
           SET email_verified = true, updated_at = $2
           WHERE id = $1 AND disabled_at IS NULL
           RETURNING ${USER_COLUMNS}`,
          [taken, stamp],
        );
        const row = updated.rows[0];
        return row === undefined ? undefined : toOwnUser(row);
      });
    },

    async disableUser(userId) {
      const stamp = new Date(now());
      return options.sql.transaction(async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          "UPDATE auth_users SET disabled_at = $2, updated_at = $2 WHERE id = $1 AND disabled_at IS NULL RETURNING id",
          [userId, stamp],
        );
        await tx.query("DELETE FROM auth_sessions WHERE user_id = $1", [userId]);
        await tx.query("DELETE FROM auth_tokens WHERE user_id = $1", [userId]);
        return rows.length > 0;
      });
    },

    revokeSessions(userId) {
      return store.closeAllOf(userId);
    },
  };
}

/** Takes a token, once; answers whose it is, if it is for this and not too old. */
async function takeToken(tx: SqlQueryable, raw: string, purpose: OwnTokenPurpose, stamp: Date): Promise<string | undefined> {
  const { rows } = await tx.query<{ user_id: string; live: boolean }>(
    "DELETE FROM auth_tokens WHERE token_digest = $1 AND purpose = $2 RETURNING user_id, expires_at > $3 AS live",
    [digest(raw), purpose, stamp],
  );
  return rows[0]?.live ? rows[0].user_id : undefined;
}

/** Runs at most `size` at once; as many as `most` wait for their turn, and the next one fails with `busy`. */
function queue(size: number, most: number): <T>(run: () => Promise<T>) => Promise<T> {
  let free = size;
  const waiting: (() => void)[] = [];
  return async (run) => {
    if (free > 0) free -= 1;
    else if (waiting.length >= most) throw new AuthError("busy");
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next === undefined) free += 1;
      else next();
    }
  };
}

const USER_COLUMNS = "id, email, name, roles::text AS roles, email_verified, credential_version";

interface UserRow {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly roles: string;
  readonly email_verified: boolean;
  readonly credential_version: number;
}

function toOwnUser(row: UserRow): OwnUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    roles: JSON.parse(row.roles) as string[],
    emailVerified: row.email_verified,
    credentialVersion: row.credential_version,
  };
}

function normalizeEmail(raw: string): string | undefined {
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) return undefined;
  return EMAIL_SHAPE.test(email) ? email : undefined;
}
