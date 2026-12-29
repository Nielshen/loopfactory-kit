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
import { cookie, hostOf, isFromOwnPage, isUnsafe, SESSION_COOKIE, setCookie } from "./http.ts";
import { type SqlClient, Store } from "./store.ts";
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

export type OwnTokenPurpose = "reset" | "magic" | "verify";

export interface OwnUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly roles: readonly string[];
  readonly emailVerified: boolean;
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

export interface OwnAuth {
  /**
   * Registers a new end-user with an Argon2id password hash. The roles stand
   * apart from `input`, which may be a request's body: nobody gives themselves one.
   */
  register(input: { readonly email: string; readonly password: string; readonly name: string }, roles?: readonly string[]): Promise<RegisterResult>;
  /** Verifies email + password with constant-time dummy hashing for unknown/disabled accounts. Nobody with an unverified email, unless `sendsMail` is false. */
  authenticate(email: string, password: string): Promise<OwnUser | undefined>;
  /** Opens a session for a user `authenticate` or `consumeToken` gave, not one fresh from `register`, whose email is unverified. Stores it in Postgres and returns the `__Host-session` Set-Cookie header. */
  createSession(user: OwnUser, request?: Request): Promise<{ readonly session: Session; readonly setCookie: string }>;
  /** Resolves the caller's session with strict Origin/CSRF checks on unsafe requests. */
  session(request: Request): Promise<Session | undefined>;
  /** Ends the current session. Only for a page of the app, whatever the method: else there is no `setCookie`, and nothing happens. */
  signOut(request: Request): Promise<{ readonly cleared: boolean; readonly setCookie?: string }>;
  /** Issues a single-use token (stored as SHA-256 only) for an active user by email. */
  issueToken(email: string, purpose: OwnTokenPurpose): Promise<{ readonly token: string; readonly user: OwnUser; readonly expiresAt: Date } | undefined>;
  /** Atomically consumes a single-use token if valid and unexpired. */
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
  const inTurn = queue(HASHES_AT_ONCE);
  const hashPassword = (password: string) => inTurn(() => (options.hashPassword ?? defaultHash)(password));
  const verifyPassword = (password: string, hash: string) => inTurn(() => (options.verifyPassword ?? defaultVerify)(password, hash));
  const admission = digest(`own-users:v1:${hosts.toSorted().join(",")}`);
  const store = new Store(options.sql, { admission, idleMs, absoluteMs });

  // Lazily computed once per instance so unknown-email authentication performs
  // the exact same cryptographic work as a real password check.
  let dummyHashPromise: Promise<string> | undefined;
  const getDummyHash = (): Promise<string> => {
    dummyHashPromise ??= hashPassword(`dummy-${randomToken()}`);
    return dummyHashPromise;
  };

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
         RETURNING id, email, name, roles::text AS roles, email_verified`,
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
        await verifyPassword("invalid", dummyHash).catch(() => false);
        return undefined;
      }
      const { rows } = await options.sql.query<UserRow & { password_hash: string; disabled_at: Date | string | null }>(
        "SELECT id, email, name, password_hash, roles::text AS roles, email_verified, disabled_at FROM auth_users WHERE email = $1",
        [email],
      );
      const row = rows[0];
      if (row === undefined || row.disabled_at !== null) {
        await verifyPassword(password, dummyHash).catch(() => false);
        return undefined;
      }
      const ok = await verifyPassword(password, row.password_hash);
      return ok && (row.email_verified || !sendsMail) ? toOwnUser(row) : undefined;
    },

    async createSession(user, request) {
      const raw = randomToken();
      const before = request === undefined ? undefined : cookie(request, SESSION_COOKIE);
      const stamp = now();
      await store.open(
        digest(raw),
        { userId: user.id, name: user.name, roles: [...user.roles] },
        before === undefined ? undefined : digest(before),
        stamp,
      );
      return {
        session: {
          user: { id: user.id, name: user.name },
          roles: [...user.roles],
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
      // Ensure disabled users lose access immediately even if a session row exists.
      const { rows } = await options.sql.query<{ disabled_at: Date | string | null }>(
        "SELECT disabled_at FROM auth_users WHERE id = $1",
        [found.userId],
      );
      if (rows[0] === undefined || rows[0].disabled_at !== null) return undefined;
      return {
        user: { id: found.userId, name: found.name },
        roles: found.roles,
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
        "SELECT id, email, name, roles::text AS roles, email_verified, disabled_at FROM auth_users WHERE email = $1",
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
      const { rows } = await options.sql.query<UserRow & { live: boolean; disabled_at: Date | string | null }>(
        `WITH taken AS (
           DELETE FROM auth_tokens
           WHERE token_digest = $1 AND purpose = $2
           RETURNING user_id, expires_at > $3 AS live
         )
         SELECT u.id, u.email, u.name, u.roles::text AS roles, u.email_verified, u.disabled_at, taken.live
         FROM taken
         JOIN auth_users u ON u.id = taken.user_id`,
        [digest(raw), purpose, stamp],
      );
      const row = rows[0];
      if (row === undefined || !row.live || row.disabled_at !== null) return undefined;
      return toOwnUser(row);
    },

    async resetPassword(raw, newPassword) {
      if (!validPassword(newPassword)) return { ok: false, reason: "weak_password" };
      if (!isToken(raw)) return { ok: false, reason: "invalid_token" };
      const stamp = new Date(now());
      const newHash = await hashPassword(newPassword);
      const userId = await options.sql.transaction(async (tx) => {
        const { rows } = await tx.query<{ user_id: string; live: boolean }>(
          "DELETE FROM auth_tokens WHERE token_digest = $1 AND purpose = 'reset' RETURNING user_id, expires_at > $2 AS live",
          [digest(raw), stamp],
        );
        const taken = rows[0];
        if (taken === undefined || !taken.live) return undefined;
        const updated = await tx.query<{ id: string }>(
          "UPDATE auth_users SET password_hash = $2, updated_at = $3, email_verified = email_verified OR $4 WHERE id = $1 AND disabled_at IS NULL RETURNING id",
          [taken.user_id, newHash, stamp, sendsMail],
        );
        if (updated.rows[0] === undefined) return undefined;
        await tx.query("DELETE FROM auth_sessions WHERE user_id = $1", [taken.user_id]);
        // Whoever read the mailbox before may hold another one.
        await tx.query("DELETE FROM auth_tokens WHERE user_id = $1", [taken.user_id]);
        return taken.user_id;
      });
      return userId === undefined ? { ok: false, reason: "invalid_token" } : { ok: true, userId };
    },

    async verifyEmail(raw) {
      if (!isToken(raw)) return undefined;
      const stamp = new Date(now());
      return options.sql.transaction(async (tx) => {
        const { rows } = await tx.query<{ user_id: string; live: boolean }>(
          "DELETE FROM auth_tokens WHERE token_digest = $1 AND purpose = 'verify' RETURNING user_id, expires_at > $2 AS live",
          [digest(raw), stamp],
        );
        const taken = rows[0];
        if (taken === undefined || !taken.live) return undefined;
        const updated = await tx.query<UserRow>(
          `UPDATE auth_users
           SET email_verified = true, updated_at = $2
           WHERE id = $1 AND disabled_at IS NULL
           RETURNING id, email, name, roles::text AS roles, email_verified`,
          [taken.user_id, stamp],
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

/** Runs at most `size` at once; the others wait for their turn. */
function queue(size: number): <T>(run: () => Promise<T>) => Promise<T> {
  let free = size;
  const waiting: (() => void)[] = [];
  return async (run) => {
    if (free > 0) free -= 1;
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

interface UserRow {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly roles: string;
  readonly email_verified: boolean;
}

function toOwnUser(row: UserRow): OwnUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    roles: JSON.parse(row.roles) as string[],
    emailVerified: row.email_verified,
  };
}

function normalizeEmail(raw: string): string | undefined {
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) return undefined;
  return EMAIL_SHAPE.test(email) ? email : undefined;
}
