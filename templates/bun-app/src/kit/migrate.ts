/**
 * Runs the SQL files of `migrations/` in the order of their numbers, each
 * once. Forward only: a mistake is corrected by the next file.
 *
 * They run at the start, if the app's role may change the schema, and in
 * tests. Planned: a job of the platform runs them before each release, as the
 * role that owns the app's schema, with the same code (`migrations/`) and the
 * same table of what ran. Everything pending runs in one transaction, which
 * holds a lock, so two starts at once run it once. A file cannot hold what
 * Postgres refuses in a transaction (`CREATE INDEX CONCURRENTLY`).
 *
 *   bun src/kit/migrate.ts          with the DATABASE_URL of a role that owns the schema
 *   bun src/kit/migrate.ts check    reads the files only, with every rule of migrations/lint.ts
 */
import { ConfigError, connect, type Database } from "./db.ts";
import { appliedMigrations, checkMigrations, describeFinding, MigrationError, planMigrations, readMigrations, runMigrations } from "./migrations/index.ts";

const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url).pathname;
/** Long enough for a table of moderate size; a lock on a table in use gives up sooner. */
const LIMIT_MS = 300_000;

/** Applies what is missing and returns the names. `app` separates apps that share one database. */
export async function migrate(db: Database, options: { dir?: string; app?: string } = {}): Promise<string[]> {
  const app = options.app ?? process.env["LF_APP"] ?? "app";
  const client = { query: db.query, transaction: <T>(run: (tx: Pick<Database, "query">) => Promise<T>) => db.transaction(run, { limitMs: LIMIT_MS }) };
  try {
    const found = await readMigrations(options.dir ?? MIGRATIONS_DIR);
    // The usual start has nothing to run: one look, with the time limit and a connection of the pool.
    if (found.problems.length === 0 && planMigrations(found.files, await appliedMigrations(db, app)).pending.length === 0) return [];
    const { ran } = await runMigrations(client, found, { app });
    return ran.map(({ name }) => name);
  } catch (error) {
    if (!(error instanceof MigrationError) || ["failed", "session", "history"].includes(error.code)) throw error;
    const help = error.code === "not-allowed" ? `. Run \`LF_APP=${app} bun src/kit/migrate.ts\` with the DATABASE_URL of the role that owns it, then start again.` : "";
    throw new ConfigError(error.message + help);
  }
}

/** Prints every finding; the exit code is 1 when there is one. */
async function check(dir = MIGRATIONS_DIR): Promise<void> {
  const { count, findings } = await checkMigrations(dir);
  for (const finding of findings) console.error(describeFinding(finding));
  if (findings.length > 0) process.exit(1);
  console.log(`migrations: ${count} checked, ok`);
}

if (import.meta.main) {
  try {
    const [command, dir] = process.argv.slice(2);
    if (command === "check") {
      await check(dir);
      process.exit(0);
    }
    if (command !== undefined) throw new ConfigError(`unknown command ${command}; there is \`check [dir]\`, or none to run the files`);
    const db = connect(process.env);
    await db.ready(20_000);
    const names = await migrate(db);
    console.log(names.length === 0 ? "migrations: nothing to do" : `migrations: ran ${names.join(", ")}`);
    await db.close();
  } catch (error) {
    console.error(`migrations: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
