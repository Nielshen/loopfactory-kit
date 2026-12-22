/**
 * The app's Postgres, through Bun's own client and the platform's pooler.
 *
 * - Values only ever travel as parameters: a query is a tagged template.
 * - The pooler gives each transaction any server connection, so nothing may
 *   rest on a session: no `SET`, no session lock, no named statement. Each
 *   query goes out in one piece (`prepare: false`), which needs no support
 *   from the pooler and survives a change of the schema under a running app.
 * - TLS is verified for every host but this machine, whatever the URL says.
 */

export type SqlValue = string | number | bigint | boolean | null | undefined | Date | Uint8Array | SqlArray | object;
/** Made by `sql.array(values, "TEXT")`: a Postgres array. Any other array or object is sent as JSON. */
export type SqlArray = Bun.SQLArrayParameter;

/** Runs one query: ``await sql<Row>`select * from items where id = ${id}` ``. */
export interface Sql {
  <Row = Record<string, unknown>>(text: TemplateStringsArray, ...values: SqlValue[]): Promise<Row[]>;
  array(values: readonly (string | number)[], type: "TEXT" | "UUID" | "INT" | "BIGINT"): SqlArray;
}

/** One statement as a text with `$1` and its values: what a library such as `@loopfactory/files` asks for. */
export interface Queryable {
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
}

export interface Transaction extends Queryable {
  readonly sql: Sql;
  /** Runs a text of several statements, without values. For migrations. */
  script(text: string): Promise<void>;
}

export interface Database extends Queryable {
  readonly sql: Sql;
  /** All or nothing. It holds one of a few connections: no outgoing HTTP inside. */
  transaction<T>(run: (tx: Transaction) => Promise<T>, options?: { readonly limitMs?: number }): Promise<T>;
  /** Waits until the database answers, or throws why it does not. */
  ready(withinMs: number): Promise<void>;
  close(withinMs?: number): Promise<void>;
}

/** The app is configured wrongly; the message says what to set. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/** The database gave no answer: not reached, cut off, or over the time limit. */
export class DatabaseUnavailable extends Error {
  override readonly name = "DatabaseUnavailable";
}

/** The SQLSTATE of a refused query, such as `23505` for a unique violation. */
export function sqlState(error: unknown): string | undefined {
  return error instanceof Bun.SQL.PostgresError ? error.errno : undefined;
}

export interface DatabaseOptions {
  /** Connections of this process. The pooler has a few per app, shared by its copies. */
  readonly max?: number;
  /** The longest a query may take, waiting for a connection included. */
  readonly queryMs?: number;
}

const DEFAULTS = { max: 5, queryMs: 10_000 };
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

type Env = Readonly<Record<string, string | undefined>>;

/** Reads `DATABASE_URL`, `PGSSLROOTCERT` and `DATABASE_PASSWORD_FILE`. Connects on the first query. */
export function connect(env: Env, options: DatabaseOptions = {}): Database {
  return database(clientOptions(env), { ...DEFAULTS, ...options });
}

/** The settings for Bun's client. Exported for its test. */
export function clientOptions(env: Env): Bun.SQL.PostgresOrMySQLOptions {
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
  const passwordFile = env["DATABASE_PASSWORD_FILE"];
  const password = decodeURIComponent(url.password);
  return {
    adapter: "postgres",
    hostname: url.hostname.replace(/^\[|\]$/g, ""),
    port: Number(url.port || 5432),
    username: decodeURIComponent(url.username),
    // Asked again for each connection, so a renewed file needs no restart.
    password: passwordFile ? async () => (await Bun.file(passwordFile).text()).trim() : password,
    database,
    tls: tls(url, env["PGSSLROOTCERT"]),
    connection: { application_name: env["LF_APP"] ?? "bun-app" },
    prepare: false,
    connectionTimeout: 5,
    idleTimeout: 30,
    maxLifetime: 1800,
  };
}

function tls(url: URL, caFile: string | undefined): Bun.SQL.TLSOptions | "disable" {
  const mode = url.searchParams.get("sslmode");
  if (LOCAL.has(url.hostname) && (mode === null || mode === "disable") && !caFile) return "disable";
  if (mode !== null && mode !== "verify-full") {
    throw new ConfigError(
      `DATABASE_URL asks for sslmode=${mode}, which does not check the server. Use sslmode=verify-full, with the CA's file in PGSSLROOTCERT if it is a private one.`,
    );
  }
  // Without a file: the public CAs, and the file in NODE_EXTRA_CA_CERTS.
  return { rejectUnauthorized: true, ...(caFile ? { ca: Bun.file(caFile) } : {}) };
}

type Query = Bun.SQL.Query<unknown[]>;

function database(settings: Bun.SQL.PostgresOrMySQLOptions, options: Required<DatabaseOptions>): Database {
  const open = () => new Bun.SQL({ ...settings, max: options.max });
  let client = open();

  /**
   * Bun sets no limit to a running query. After `limitMs` the caller gets an
   * error and the server is asked to stop. A connection that stays silent even
   * then would block its place in the pool forever, so the pool is replaced.
   */
  const limited = async <T>(work: Promise<T>, limitMs: number, stop: () => void): Promise<T> => {
    const from = client;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stop();
        reject(new DatabaseUnavailable(`no answer from the database within ${limitMs} ms`));
        setTimeout(() => {
          if (settled || from !== client) return;
          client = open();
          void from.close({ timeout: 0 }).catch(() => {});
        }, 2_000).unref();
      }, limitMs);
    });
    const done = work.finally(() => {
      settled = true;
    });
    try {
      return await Promise.race([done, tooLate]);
    } catch (error) {
      throw explained(error);
    } finally {
      clearTimeout(timer);
    }
  };

  const runner = (on: () => Bun.SQL, limitMs: number) => {
    const run = async <Row>(start: (client: Bun.SQL) => Query) => {
      const query = start(on());
      return (await limited(query, limitMs, () => query.cancel())) as Row[];
    };
    const sql = (<Row>(text: TemplateStringsArray, ...values: SqlValue[]) => {
      if (!Array.isArray(text) || !Array.isArray(text.raw)) {
        throw new TypeError("sql is a template tag: sql`select ... ${value}`, never sql(text)");
      }
      return run<Row>((client) => client(text, ...values.map(encode)));
    }) as Sql;
    sql.array = (values, type) => client.array([...values], type);
    const query = async <Row>(text: string, values: unknown[] = []) => ({
      rows: await run<Row>((client) => client.unsafe(text, values.map(encode))),
    });
    const script = async (text: string) => {
      await run((client) => client.unsafe(text).simple());
    };
    return { sql, query, script };
  };

  const { sql, query } = runner(() => client, options.queryMs);
  return {
    sql,
    query,
    transaction: async (run, { limitMs = options.queryMs } = {}) => {
      // The limit covers the wait for a connection too. Past it the caller has
      // its error, so what still runs must not commit.
      let expired = false;
      const inTime = () => {
        if (expired) throw new DatabaseUnavailable("the transaction was over its time limit");
      };
      const work = client.begin(async (tx) => {
        inTime();
        // In an object, because Bun would await the queries in a returned array.
        const result = { value: await run(runner(() => tx, limitMs)) };
        inTime();
        return result;
      });
      const { value } = await limited(work, limitMs, () => {
        expired = true;
      });
      return value;
    },
    ready: async (withinMs) => {
      const end = Date.now() + withinMs;
      for (;;) {
        try {
          await sql`select 1`;
          return;
        } catch (error) {
          if (!(error instanceof DatabaseUnavailable) || Date.now() >= end) throw error;
          await Bun.sleep(250);
        }
      }
    },
    close: async (withinMs = 1_000) => {
      // Bun's own close can wait forever for a server that is gone.
      await Promise.race([client.close({ timeout: withinMs / 1000 }), Bun.sleep(withinMs + 100)]);
    },
  };
}

/**
 * Bun sends values without their types here, so a date or an object must
 * already be the text Postgres reads.
 */
function encode(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array || "serializedValues" in value) return value;
  if (value instanceof Promise) throw new TypeError("a query cannot be a value of another query; write it out");
  return JSON.stringify(value);
}

/** Connection lost, resources gone, shutting down, or the sign-in refused while a password changes. */
const GONE = /^(08|53|57)|^28/;

/** Everything that means "no database right now" as one error; a refused query stays as it is. */
function explained(error: unknown): unknown {
  if (!(error instanceof Error) || error instanceof DatabaseUnavailable) return error;
  const { code } = error as { code?: unknown };
  const state = sqlState(error);
  const own = state === undefined && typeof code === "string" && code.startsWith("ERR_POSTGRES_") && /CONNECTION|TIMEOUT|TLS|CANCELLED/.test(code);
  // How Bun reports a certificate that does not verify; without a text when the name is wrong.
  const certificate = "errno" in error && error.errno === 0;
  if (!own && !certificate && !(state !== undefined && GONE.test(state))) return error;
  const why = certificate && error.message === "" ? "the certificate is not for this host" : error.message;
  return new DatabaseUnavailable(`the database cannot be used: ${why}`, { cause: error });
}
