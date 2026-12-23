/**
 * Runs the SQL files of `migrations/` in the order of their numbers, each
 * once. Forward only: a mistake is corrected by the next file.
 *
 * They run at the start, if the app's role may change the schema, and in
 * tests. Planned: a job of the platform runs them before each release, as the
 * role that owns the app's schema. Either way everything pending runs in one
 * transaction. Here it holds a lock that ends with it, so two starts at once
 * run it once. A file cannot hold what Postgres refuses in a transaction
 * (`CREATE INDEX CONCURRENTLY`).
 *
 *   bun src/kit/migrate.ts          with the DATABASE_URL of a role that owns the schema
 *   bun src/kit/migrate.ts check    reads the files only, with every rule of lint.ts
 */
import { ConfigError, connect, type Database, sqlState, type Transaction } from "./db.ts";
import { AT_START, lint } from "./lint.ts";
import { checkMigrations, describeFinding, type Migration, MIGRATIONS_DIR, readMigrations } from "./migrations.ts";

/** Long enough for a table of moderate size; a lock on a table in use gives up sooner. */
const LIMIT_MS = 300_000;

interface Applied {
  readonly name: string;
  readonly checksum: string;
}

/** Applies what is missing and returns the names. `app` separates apps that share one database. */
export async function migrate(db: Database, options: { dir?: string; app?: string } = {}): Promise<string[]> {
  const files = await read(options.dir ?? MIGRATIONS_DIR);
  const app = options.app ?? process.env["LF_APP"] ?? "app";
  // The usual start: nothing to do, and the app's role may only read here.
  const missing = pending(files, await applied(db, app));
  if (missing.length === 0) return [];
  refuse(missing);
  try {
    return await db.transaction(
      async (tx) => {
        await tx.sql`select set_config('lock_timeout', '60s', true)`;
        await tx.sql`select pg_advisory_xact_lock(hashtextextended(${`migrations:${app}`}, 0))`;
        // Waiting longer for a table would hold up every query behind us.
        await tx.sql`select set_config('lock_timeout', '5s', true)`;
        await tx.sql`create table if not exists app_migrations (
          app text not null, name text not null, checksum text not null,
          applied_at timestamptz not null default now(), primary key (app, name))`;
        // Another start may have been first.
        const now = pending(files, await tx.sql<Applied>`select name, checksum from app_migrations where app = ${app}`);
        for (const { name, checksum, text } of now) {
          try {
            const before = await session(tx);
            // Postgres itself refuses a COMMIT or END inside EXECUTE, so no file can leave our transaction.
            await tx.sql`select set_config('app.migration', ${text}, true)`;
            await tx.sql`do $$ begin execute current_setting('app.migration'); end $$`;
            const after = await session(tx);
            if (after !== before) throw new Error(`it leaves ${after} behind, not ${before}. Name the schema in the statements`);
          } catch (error) {
            throw new Error(`migration ${name} failed, nothing was changed: ${reason(error)}`, { cause: error });
          }
          await tx.sql`insert into app_migrations (app, name, checksum) values (${app}, ${name}, ${checksum})`;
        }
        return now.map(({ name }) => name);
      },
      { limitMs: LIMIT_MS },
    );
  } catch (error) {
    if (sqlState(error) !== "42501") throw error;
    const names = pending(files, await applied(db, app)).map(({ name }) => name);
    throw new ConfigError(
      `migrations are missing (${names.join(", ")}) and this role may not change the schema (${reason(error)}). Run \`LF_APP=${app} bun src/kit/migrate.ts\` with the DATABASE_URL of the role that owns it, then start again.`,
    );
  }
}

/** What would change the meaning of the files after it. */
async function session({ sql }: Transaction): Promise<string> {
  const [row] = await sql<{ text: string }>`
    select format('role %s and search_path %s', current_user, current_setting('search_path')) as text`;
  return row?.text ?? "";
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function applied(db: Database, app: string): Promise<Applied[]> {
  const [table] = await db.sql<{ there: boolean }>`select to_regclass('app_migrations') is not null as there`;
  if (table?.there !== true) return [];
  try {
    return await db.sql<Applied>`select name, checksum from app_migrations where app = ${app}`;
  } catch (error) {
    if (sqlState(error) !== "42501") throw error;
    const [me] = await db.sql<{ role: string }>`select quote_ident(current_user) as role`;
    throw new ConfigError(`this role cannot see which migrations ran. As the owner of the table: grant select on app_migrations to ${me?.role}`);
  }
}

/** The files that are not applied yet. Throws when history was changed. */
function pending(files: readonly Migration[], done: readonly Applied[]): Migration[] {
  const checksums = new Map(done.map(({ name, checksum }) => [name, checksum]));
  const missing: Migration[] = [];
  for (const file of files) {
    const checksum = checksums.get(file.name);
    if (checksum === undefined) missing.push(file);
    else if (checksum !== file.checksum) {
      throw new ConfigError(`migration ${file.name} was changed after it ran. Restore the file and write the change as a new one.`);
    } else if (missing[0] !== undefined) {
      throw new ConfigError(`migration ${missing[0].name} comes before ${file.name}, which has run. Give it the next free number.`);
    }
  }
  // Names in the database without a file are fine: an older version of the app is running.
  return missing;
}

async function read(dir: string): Promise<Migration[]> {
  const { files, problems } = await readMigrations(dir);
  if (problems[0]) throw new ConfigError(describeFinding(problems[0]));
  return files;
}

/** Better known here than from Postgres or at the release. Not every rule: see `AT_START`. */
function refuse(files: readonly Migration[]): void {
  const findings = files.flatMap(({ name, text }) => lint(name, text)).filter(({ rule }) => AT_START.includes(rule));
  if (findings.length > 0) throw new ConfigError(findings.map(describeFinding).join("\n"));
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
    console.error(`migrations: ${reason(error)}`);
    process.exit(1);
  }
}
