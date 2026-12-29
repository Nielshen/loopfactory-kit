/**
 * The app's Postgres, through the client `postgres` and the platform's pooler.
 *
 * - Values only ever travel as parameters: a query is a tagged template.
 * - The pooler gives each transaction any server connection, so nothing may
 *   rest on a session: no `SET`, no session lock, no named statement. Each
 *   query goes out in one piece (`prepare: false`), which needs no support
 *   from the pooler and survives a change of the schema under a running app.
 * - TLS is verified for every host but this machine, whatever the URL says.
 */
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { DatabaseUnavailable, sqlState } from "./db-errors.ts";
import { type PasswordFile, PasswordFileError, passwordFile } from "./password-file.ts";

export { DatabaseUnavailable, sqlState };

/** An array or object becomes what the query needs there: a Postgres array or JSON. */
export type SqlValue = string | number | bigint | boolean | null | undefined | Date | Uint8Array | object;

/** Runs one query: ``await sql<Row>`select * from items where id = ${id}` ``. */
export type Sql = <Row = Record<string, unknown>>(text: TemplateStringsArray, ...values: SqlValue[]) => Promise<Row[]>;

/** One statement as a text with `$1` and its values: what a library such as `@loopfactory/files` asks for. */
export interface Queryable {
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
}

export interface Transaction extends Queryable {
  readonly sql: Sql;
}

export interface Database extends Queryable {
  readonly sql: Sql;
  /**
   * All or nothing: once a statement failed, the transaction fails with its
   * error, also when `run` caught it. It holds one of a few connections, so no
   * outgoing HTTP inside.
   */
  transaction<T>(run: (tx: Transaction) => Promise<T>, options?: { readonly limitMs?: number }): Promise<T>;
  /** Waits until the database answers, or throws why it does not. */
  ready(withinMs: number): Promise<void>;
  close(withinMs?: number): Promise<void>;
}

/** The app is configured wrongly; the message says what to set. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

export interface DatabaseOptions {
  /** Connections of this process. The pooler has a few per app, shared by its copies. */
  readonly max?: number;
  /**
   * The longest a query or a whole transaction may take, waiting for a
   * connection included; only a server that says nothing at all can take up to
   * twice as long and 2 s. From Postgres 17 on. An older one limits each
   * statement and each pause between two, not their sum.
   */
  readonly queryMs?: number;
  /** One line when the file in `PGSSLROOTCERT` turns bad, and one when it is good again. By default to standard error, as JSON. */
  readonly log?: Log;
}

type Log = (entry: Record<string, unknown>) => void;
const toStderr: Log = (entry) => console.error(JSON.stringify(entry));

/**
 * How long a query goes on trying the passwords of the file, and how long it
 * waits in between. However many queries do so, a pool signs in once at a time
 * after a refusal, and `pause` says when.
 */
const OTHER_PASSWORD_MS = 1_000;
const PAUSE_MS = 30;
/**
 * The longest the client stays away after a failed sign-in, in seconds; a
 * query in that time fails at once. So this is also how long the app is still
 * away once the database or the password is back. The client's own 20 s cost
 * a sign-in every 10 to 20 s at the least; this costs one every 2.5 to 5 s.
 */
export const PAUSE_MAX_S = 5;
const DEFAULTS = { max: 5, queryMs: 10_000 };
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Reads `DATABASE_URL`, `PGSSLROOTCERT` and `DATABASE_PASSWORD_FILE`, whose
 * password wins over one in the URL. Connects on the first query.
 */
export function connect(env: Env, options: DatabaseOptions = {}): Database {
  const settings = clientOptions(env, options.log);
  const file = env["DATABASE_PASSWORD_FILE"];
  const login = file ? passwordFile(file) : undefined;
  return database(settings, login, { ...DEFAULTS, ...options });
}

/** The settings for the client, with the password of the URL. Exported for its test. */
export function clientOptions(env: Env, log = toStderr): Settings {
  const text = env["DATABASE_URL"]?.trim();
  if (!text) {
    throw new ConfigError(
      "DATABASE_URL is not set. On the platform it comes with `postgres = true` in app.toml; on your machine `bun run dev` starts a database.",
    );
  }
  // Never repeat the URL in a message: it holds the password.
  const url = URL.parse(text);
  if (url === null || !/^postgres(ql)?:$/.test(url.protocol)) {
    throw new ConfigError("DATABASE_URL is not a postgres:// URL");
  }
  const database = decodeURIComponent(url.pathname.slice(1));
  if (url.hostname === "" || url.username === "" || database === "") {
    throw new ConfigError("DATABASE_URL must name a host, a user and a database");
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    ssl: tls(url, env["PGSSLROOTCERT"], log),
    connection: { application_name: env["LF_APP"] ?? "bun-app" },
    prepare: false,
    // No question about the types of the database before the first query.
    fetch_types: false,
    transform: { undefined: null },
    onnotice: false,
    idle_timeout: 30,
  };
}

function tls(url: URL, caFile: string | undefined, log: Log): false | { rejectUnauthorized: true; ca?: string } {
  const mode = url.searchParams.get("sslmode");
  if (LOCAL.has(url.hostname) && (mode === null || mode === "disable") && !caFile) return false;
  if (mode !== null && mode !== "verify-full") {
    throw new ConfigError(
      `DATABASE_URL asks for sslmode=${mode}, which does not check the server. Use sslmode=verify-full, with the CA's file in PGSSLROOTCERT if it is a private one.`,
    );
  }
  // Without a file: the public CAs, and the file in NODE_EXTRA_CA_CERTS.
  return caFile ? withCa(caFile, log) : { rejectUnauthorized: true };
}

const STAYS = "the CA stays as it was last read";

/**
 * The client copies these settings for each connection, so each reads the file
 * anew: a new CA needs no restart. A file that is missing or has a broken
 * certificate, as for a moment while it changes, leaves the CA as it was. One cut
 * between two certificates counts with the first alone until it is whole. A CA
 * that is taken out counts for no new connection, but an open one stays until its
 * `max_lifetime` is over, an hour at most.
 */
function withCa(file: string, log: Log): { rejectUnauthorized: true; ca: string } {
  // At the start such a file is an error: with an empty `ca` the client would go by the public CAs.
  const first = certificates(readFileSync(file, "utf8"));
  if (first === undefined) throw new ConfigError(`PGSSLROOTCERT: ${file} has no certificate, or a broken one`);
  let last = first;
  let isBad = false;
  // Not for each connection: a file that stays bad would fill the log.
  const turns = (bad: boolean, entry: Record<string, unknown>) => {
    if (bad !== isBad) log({ ...entry, event: "database-ca", file });
    isBad = bad;
  };
  return {
    rejectUnauthorized: true,
    get ca() {
      try {
        const found = certificates(readFileSync(file, "utf8"));
        last = found ?? last;
        if (found === undefined) turns(true, { level: "error", error: `no certificate, or a broken one; ${STAYS}` });
        else turns(false, { level: "info", outcome: "good again" });
      } catch (error) {
        turns(true, { level: "error", error: `not readable (${(error as NodeJS.ErrnoException).code}); ${STAYS}` });
      }
      return last;
    },
  };
}

/**
 * The certificates of the file, written anew, so that the client gets what was
 * read here and nothing else; undefined without one, or if one is broken. Other
 * blocks are left out, such as a key, or a `TRUSTED CERTIFICATE`, whose limits
 * would be lost here.
 */
function certificates(text: string): string | undefined {
  const found = text.split(/(?=-----BEGIN (?:X509 )?CERTIFICATE-----)/).filter((one) => /^-----BEGIN (?:X509 )?CERTIFICATE-----/.test(one));
  try {
    return found.map((one) => new X509Certificate(one).toString()).join("\n") || undefined;
  } catch {
    return undefined;
  }
}

type Settings = postgres.Options<Record<string, never>>;

/** What a pool of `size` gets beside the settings: its limits, the pause, and the file's password if there is a file. Exported for its test. */
export function poolOptions(settings: Settings, size: number, limitMs: number, file: PasswordFile | undefined): Settings {
  const limit = limitMs / 1000;
  // `cancel_timeout`: how long a server that is asked to stop a query may stay silent before the connection is closed.
  const limits = { max: size, queue_timeout: limit, query_timeout: limit, connect_timeout: Math.min(5, limit), cancel_timeout: Math.min(2, limit) };
  // The client asks for the password again for each connection.
  return { ...settings, ...limits, backoff: pause(size), ...(file && { password: file.password }) };
}

/** After a refused sign-in: which file, how often and how long to go on, and what to do once a sign-in worked. */
interface Trying {
  readonly file?: PasswordFile | undefined;
  readonly tries?: number;
  readonly tryMs?: number;
  readonly begins?: (() => void) | undefined;
  /** The time was over while a further try still waited for its connection. */
  readonly gaveUp?: () => void;
}

function database(settings: Settings, login: PasswordFile | undefined, { max, queryMs }: typeof DEFAULTS): Database {
  const open = (size: number, limitMs: number, file = login) => postgres(poolOptions(settings, size, limitMs, file));
  const pool = open(max, queryMs);

  /**
   * Every query runs in a transaction, a single one too. So whatever ends
   * before the commit is sent, a time limit or a lost connection, has changed
   * nothing for certain. The client fails the transaction once a statement in
   * it failed, and closes a connection that stays silent. The server ends one
   * that takes too long, also when it is this app that does not go on.
   */
  const transact = async <T>(client: postgres.Sql, limitMs: number, run: (tx: Transaction) => Promise<T>, trying: Trying = {}): Promise<T> => {
    const { file = login, tries = Number.POSITIVE_INFINITY, tryMs = limitMs / 2, begins, gaveUp } = trying;
    const from = performance.now();
    let begun = false;
    let late = false;
    let committing = false;
    const once = async (): Promise<T> => {
      const { value } = await client.begin(async (tx) => {
        // The caller has its answer already: nothing may run any more.
        if (late) throw new Error("over the time limit");
        begun = true;
        begins?.();
        const left = Math.max(1, limitMs - (performance.now() - from));
        const ms = (part: number) => `${Math.ceil(left * part)}ms`;
        const sent: Promise<unknown>[] = [];
        // For this transaction only: through a pooler nothing else holds. Sent together with the first statement.
        tx`select set_config('statement_timeout', ${ms(0.9)}, true), set_config(
          case when current_setting('server_version_num')::int >= 170000
          then 'transaction_timeout' else 'idle_in_transaction_session_timeout' end, ${ms(1)}, true)`.catch(() => {});
        const result = await run(statements(tx, sent));
        // Also those nobody awaited, so that a failure comes out with its own error.
        await Promise.all(sent);
        committing = true;
        // In an object, because the client would await the queries in a returned array.
        return { value: result };
      });
      return value as T;
    };
    /** The client gives each try the whole limit to wait for a connection; a further one has only what is left. */
    const again = (refusal: unknown) =>
      new Promise<T>((resolve, reject) => {
        const stop = () => {
          if (begun) return;
          late = true;
          gaveUp?.();
          reject(refusal);
        };
        const timer = setTimeout(stop, limitMs - (performance.now() - from));
        once()
          .then(resolve, reject)
          .finally(() => clearTimeout(timer));
      });
    let refusal: unknown;
    let until = from + tryMs;
    for (let tried = 1; ; tried += 1) {
      try {
        return await (tried === 1 ? once() : again(refusal));
      } catch (error) {
        // Refused at the sign-in, so nothing was sent: again, with the other password of the file.
        const other = !late && !begun && refusedLogin(error) && (await file?.refused(limitMs - (performance.now() - from))) === true;
        if (tried === 1) until = Math.min(until, performance.now() + OTHER_PASSWORD_MS);
        if (!other || tried === tries || performance.now() > until) throw explained(error, committing);
        refusal = error;
        await Bun.sleep(PAUSE_MS);
      }
    }
  };

  const sql = tag((text, values) => transact(pool, queryMs, (tx) => tx.sql(text, ...values)));
  return {
    sql,
    query: (text, values) => transact(pool, queryMs, (tx) => tx.query(text, values)),
    transaction: async (run, { limitMs } = {}) => {
      if (limitMs === undefined) return transact(pool, queryMs, run);
      const file = login?.own();
      const own = open(1, limitMs, file);
      let timeout = 1;
      try {
        // One sign-in at a time, so each password is tried once.
        return await transact(own, limitMs, run, { file, tries: 2, begins: file?.worked, gaveUp: () => void (timeout = 0) });
      } finally {
        await own.end({ timeout });
      }
    },
    ready: async (withinMs) => {
      const end = Date.now() + withinMs;
      for (;;) {
        try {
          await transact(pool, queryMs, (tx) => tx.sql`select 1`, { tryMs: Math.min(queryMs / 2, end - Date.now()) });
          return;
        } catch (error) {
          if (!(error instanceof DatabaseUnavailable) || Date.now() >= end) throw error;
          await Bun.sleep(250);
        }
      }
    },
    close: (withinMs = 1_000) => pool.end({ timeout: withinMs / 1000 }),
  };
}

function statements(client: postgres.TransactionSql, sent: Promise<unknown>[]): Transaction {
  /** The client sends a query only once it is awaited; a forgotten `await` must not lose a write. */
  const send = (query: PromiseLike<Iterable<unknown>>): Promise<unknown[]> => {
    const rows = (async () => [...(await query)])();
    rows.catch(() => {});
    sent.push(rows);
    return rows;
  };
  return {
    sql: tag((text, values) => send(client(text, ...(values as postgres.ParameterOrFragment<never>[])))),
    query: async <Row>(text: string, values: unknown[] = []) => ({ rows: (await send(client.unsafe(text, values as never[]))) as Row[] }),
  };
}

/** The template tag. A text built by hand never gets past it. */
function tag(run: (text: TemplateStringsArray, values: SqlValue[]) => Promise<unknown[]>): Sql {
  return ((text: TemplateStringsArray, ...values: SqlValue[]) => {
    if (!Array.isArray(text) || !Array.isArray(text.raw)) {
      throw new TypeError("sql is a template tag: sql`select ... ${value}`, never sql(text)");
    }
    if (values.some((value) => value instanceof Promise)) {
      throw new TypeError("a query cannot be a value of another query; write it out");
    }
    const rows = run(text, values);
    rows.catch(() => {});
    return rows;
  }) as Sql;
}

/**
 * How PgBouncer refuses a password: with the SQLSTATE of all its own errors,
 * so only the text tells. From `src/client.c` and `src/proto.c` of 1.26.2.
 */
const PGBOUNCER_REFUSAL = { state: "08P01", texts: ["password authentication failed", "SASL authentication failed"] };

/**
 * The client's own pause in seconds after so many failures in a row, but a
 * pool of `size` that failed as a whole counts as one: else a change of the
 * password, or a database that was away for a moment, which every sign-in
 * under way meets, costs seconds. Half of it is by chance (`random`, 0 to
 * 1), and it never exceeds `PAUSE_MAX_S`. Exported for its test.
 */
export function pause(size: number, random: () => number = Math.random): (failures: number) => number {
  return (failures) => (0.5 + random() / 2) * Math.min(3 ** Math.max(1, failures - size + 1) / 100, PAUSE_MAX_S);
}

/** The server said no to the password: Postgres's SQLSTATE class 28, or the pooler. */
function refusedLogin(error: unknown): boolean {
  const state = sqlState(error);
  if (state === PGBOUNCER_REFUSAL.state) return PGBOUNCER_REFUSAL.texts.includes((error as Error).message);
  return state?.startsWith("28") === true;
}

/** Connection lost, resources gone, shutting down, over a time limit, or the sign-in refused while a password changes. */
const GONE = /^(08|53|57|28|25P0[34])/;
/** The client's own codes, the system's and those of TLS. */
const LOST = /^(CONNECT|QUERY_TIMEOUT|QUEUE_TIMEOUT|E[A-Z]+$|ERR_TLS|.*CERT|UNABLE_TO|SSL|SERVER_)/;

/** Everything that means "no database right now" as one error; a refused query stays as it is. */
function explained(error: unknown, committing: boolean): unknown {
  if (!(error instanceof Error)) return error;
  const state = sqlState(error);
  const { code } = error as { code?: unknown };
  const lost = error instanceof PasswordFileError ? true : state === undefined ? typeof code === "string" && LOST.test(code) : GONE.test(state);
  return lost ? new DatabaseUnavailable(`the database cannot be used: ${error.message}`, { cause: error, outcomeUnknown: committing }) : error;
}
