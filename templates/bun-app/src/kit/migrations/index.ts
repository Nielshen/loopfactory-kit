// A copy of packages/migrate/src in loopfactory-kit, made by `bun run migrate:copy`: change it there.
/**
 * An app's database migrations: numbered SQL files, run forward only, each
 * once, all that is missing in one transaction.
 *
 * What every place that runs or checks them must agree on is here: the names
 * and the order of the files, their checksums, the table that remembers them,
 * the rules (`lint.ts`), the plan, and the one transaction. What differs is
 * the caller's: which role logs in and how, one run at a time across
 * processes, time limits, where the files come from, and the checks before the
 * commit, which are hooks.
 *
 *   const run = await runMigrations(client, await readMigrations("migrations"), { app: "web" });
 *
 * The SQL may be hostile only as far as its role allows. The runner makes sure
 * that a file cannot leave the transaction, cannot change the role or the
 * search_path for what comes after it, cannot fake the history of its app, and
 * writes no row and no catalog entry once `beforeCommit` has looked. No
 * statement of the runner calls anything that a file made. Everything else is
 * up to the role and the hooks: apps that share a role can change each other's
 * tables.
 */
export { checkMigrations, describeFinding, migrationChecksum, orderMigrations, readMigrations } from "./files.ts";
export { AT_START, contractReason, lint } from "./lint.ts";
export { postgresJs, type PostgresJs } from "./postgres-js.ts";
export { appliedMigrations, planMigrations, runMigrations } from "./run.ts";

/** One file of `migrations/`. */
export interface Migration {
  /** Such as `0001_create_items.sql`. */
  readonly name: string;
  /** With `\n` at the end of each line, whatever the file has. */
  readonly text: string;
  /** SHA-256 of `text` in hex. Databases hold it: how it is made never changes. */
  readonly checksum: string;
}

/** The files in the order in which they run, and which names do not fit. `runMigrations` refuses them if there is any problem. */
export interface MigrationFiles {
  readonly files: readonly Migration[];
  readonly problems: readonly Finding[];
}

/** What a rule says about a line of a file. */
export interface Finding {
  readonly file: string;
  /** From 1. */
  readonly line: number;
  /** Such as `drop` or `security-definer`. */
  readonly rule: string;
  readonly what: string;
  readonly instead: string;
  /** Allowed in a file with `-- contract: <reason>`, which `lint` then no longer reports. The others never are. */
  readonly contract: boolean;
}

/**
 * A file that ran, as the table `app_migrations (app, name, checksum,
 * applied_at)` holds it. The table is the first of that name in the schemas of
 * the session's `search_path`, temporary ones left out. Whoever starts the app
 * needs `SELECT` on it. It must be as the runner made it: an index, a trigger
 * or a policy on it could run code of a file in the session of whoever reads.
 * So the runner looks at the catalog first and refuses with `history`. Between
 * that look and the reading the owner can still change it, therefore never read
 * it with a login that may do more than the files' own, such as `postgres`.
 */
export interface AppliedMigration {
  readonly name: string;
  readonly checksum: string;
}

export interface MigrationPlan {
  /** What is still to run, in order. */
  readonly pending: readonly Migration[];
  /** Names that ran and have no file here: an older version of the app looks at a newer schema. No error. */
  readonly unknown: readonly string[];
}

/**
 * Runs one statement with `$1`, `$2`, ... as text parameters. PGlite, and the
 * `Database` of the bun-app template, fit as they are.
 */
export interface MigrationSession {
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
}

/**
 * The caller's connection, logged in as the role that owns the app's schema.
 * For `postgres` there is `postgresJs`. Each run needs a connection of its own,
 * closed afterwards: a file can leave settings, temporary tables, prepared
 * statements and session locks behind. Send each statement with its text, not
 * as a named prepared one, which a file could replace. Set a time limit: SQL
 * can run forever. And set the `search_path` yourself, for what the role has
 * stored may come from a file that ran before.
 */
export interface MigrationClient extends MigrationSession {
  /**
   * `begin`, `run` on that one connection, then `commit`; `rollback` when `run`
   * throws. It resolves only once the commit was confirmed, and rejects with
   * the error `run` threw. A run calls it up to three times: to read the history,
   * read only; for the files; and to read again if the role may not run them.
   */
  transaction<T>(run: (tx: MigrationSession) => Promise<T>): Promise<T>;
}

/**
 * The caller's part of the transaction. A hook that throws undoes everything,
 * and its error comes out of `runMigrations` unchanged. Without anything to
 * run no hook is called.
 *
 * Both run with the search_path `pg_catalog, pg_temp`, so that a plain name or
 * operator is Postgres's own, whatever the files made. Name the schema of
 * anything else. Temporary tables and types of the files come last, but come.
 */
export interface MigrationHooks {
  /** The first statements in the transaction, before the lock and before any SQL of a file: the settings the files start with. A search_path set here is that of the files, instead of the session's. */
  begin?(tx: MigrationSession): Promise<void>;
  /**
   * The last statements before the commit: the place for checks of the catalog
   * and for fixed statements. Deferred triggers have fired and cursors are
   * closed, so no code of a file runs here unless a statement calls it: read
   * `pg_catalog`, and never the app's own tables or views. A trigger can defer
   * itself again and run at the commit, but the transaction is read only then,
   * for good. It can still fail or delay the commit, send a NOTIFY, count in the
   * statistics, or take a lock that lasts as long as the session; it cannot write
   * a row or change the catalog.
   */
  beforeCommit?(tx: MigrationSession, ran: readonly Migration[]): Promise<void>;
}

export interface MigrationOptions {
  /**
   * Separates the apps that share one table; the app's `LF_APP`. The starter
   * looks for its history under the same name.
   */
  readonly app: string;
  readonly hooks?: MigrationHooks;
  /**
   * The rules of `lint` that keep a pending file from running. Default
   * `AT_START`: a file that ran somewhere cannot be corrected, so a younger
   * rule must not refuse it on the next empty database. The two limits
   * `too-deep` and `too-long` always count: nobody checked what is behind them.
   */
  readonly rules?: readonly string[];
  /**
   * What a file may store for later sessions with `ALTER ROLE ... SET` or
   * `ALTER DATABASE ... SET`, for the role of the run or its database. Default
   * `false`: anything but what decides what a name means, who a session is, or
   * whose code it loads (`search_path`, `role`, `session_authorization`,
   * `local_preload_libraries`, `session_preload_libraries`). A timezone or a
   * time limit is allowed, because a file that ran somewhere cannot be
   * corrected. `true`: nothing at all, for SQL you do not trust.
   */
  readonly strictSettings?: boolean;
  /** The longest wait for another run of the same app. Default 60 s. */
  readonly waitMs?: number;
  /** The longest wait of a file for a table in use, unless it sets its own. Default 5 s. */
  readonly lockMs?: number;
}

/** The outcome as plain data, ready for `JSON.stringify`. */
export interface MigrationRun {
  readonly app: string;
  /** What ran now, in order; empty when nothing was missing. `ms` is how long the file took. */
  readonly ran: readonly { readonly name: string; readonly checksum: string; readonly ms: number }[];
  /** As in the plan. */
  readonly unknown: readonly string[];
}

/** Why nothing was changed. */
export type MigrationErrorCode =
  /** A name that does not fit; `findings` says which. */
  | "file-name"
  /** A rule forbids it; `findings` says where. */
  | "refused"
  /** A file that ran has another checksum now. */
  | "changed"
  /** A file that did not run comes before one that did. */
  | "order"
  /** Postgres refused a statement of `file`; `sqlstate` says why. Without `file`: what the files deferred, such as a foreign key. */
  | "failed"
  /**
   * The role, the search_path or a stored setting (see `strictSettings`) is
   * another one after `file`, or, without `file`, after what the files deferred.
   * Or the search_path has no lasting schema in front to begin with.
   */
  | "session"
  /** A file changed the table of applied files or its rows, or it was not as the runner makes it before; the message says what to do. */
  | "history"
  /** This role may not read `app_migrations`. */
  | "unreadable-history"
  /** Files are missing (`pending`), and this role may not create the table that remembers them. */
  | "not-allowed";

/**
 * Nothing was changed, for certain. Any other error comes from the client or a
 * hook, unchanged; one that the client throws while it commits may leave the
 * outcome open. Then ask `appliedMigrations`.
 */
export class MigrationError extends Error {
  override readonly name = "MigrationError";
  readonly code: MigrationErrorCode;
  readonly file?: string;
  readonly sqlstate?: string;
  readonly findings?: readonly Finding[];
  readonly pending?: readonly string[];

  constructor(code: MigrationErrorCode, message: string, more: ErrorOptions & Pick<MigrationError, "file" | "sqlstate" | "findings" | "pending"> = {}) {
    super(message, more.cause === undefined ? undefined : { cause: more.cause });
    this.code = code;
    if (more.file !== undefined) this.file = more.file;
    if (more.sqlstate !== undefined) this.sqlstate = more.sqlstate;
    if (more.findings !== undefined) this.findings = more.findings;
    if (more.pending !== undefined) this.pending = more.pending;
  }
}
