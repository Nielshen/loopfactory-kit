// A copy of packages/migrate/src in loopfactory-kit, made by `bun run migrate:copy`: change it there.
/** The history, the plan, and the one transaction. */
import { describeFinding } from "./files.ts";
import {
  type AppliedMigration,
  type Finding,
  type Migration,
  type MigrationClient,
  MigrationError,
  type MigrationFiles,
  type MigrationOptions,
  type MigrationPlan,
  type MigrationRun,
  type MigrationSession,
} from "./index.ts";
import { AT_START, lint } from "./lint.ts";

/** What ran for `app` so far, or nothing where the table is not there yet. */
export async function appliedMigrations(db: MigrationSession, app: string): Promise<AppliedMigration[]> {
  const { rows } = await db.query<{ there: boolean }>("select pg_catalog.to_regclass('app_migrations') is not null as there");
  if (rows[0]?.there !== true) return [];
  try {
    return await history(db, app);
  } catch (error) {
    if (sqlState(error) !== "42501") throw error;
    const me = await db.query<{ role: string }>("select pg_catalog.quote_ident(current_user) as role");
    throw new MigrationError(
      "unreadable-history",
      `this role cannot see which migrations ran. As the owner of the table: grant select on app_migrations to ${me.rows[0]?.role}`,
      { cause: error, sqlstate: "42501" },
    );
  }
}

const history = async (db: MigrationSession, app: string) =>
  (await db.query<AppliedMigration>("select name, checksum from app_migrations where app = $1 order by name", [app])).rows;

/** What is still to run. Throws `changed` or `order` when the files do not continue what ran. */
export function planMigrations(files: readonly Migration[], applied: readonly AppliedMigration[]): MigrationPlan {
  const checksums = new Map(applied.map(({ name, checksum }) => [name, checksum]));
  const pending: Migration[] = [];
  for (const file of files) {
    const checksum = checksums.get(file.name);
    checksums.delete(file.name);
    if (checksum === undefined) pending.push(file);
    else if (checksum !== file.checksum) {
      throw new MigrationError("changed", `migration ${file.name} was changed after it ran. Restore the file and write the change as a new one.`, { file: file.name });
    } else if (pending[0] !== undefined) {
      throw new MigrationError("order", `migration ${pending[0].name} comes before ${file.name}, which has run. Give it the next free number.`, { file: pending[0].name });
    }
  }
  return { pending, unknown: [...checksums.keys()] };
}

/** Runs what is missing, all of it or nothing. */
export async function runMigrations(client: MigrationClient, { files, problems }: MigrationFiles, options: MigrationOptions): Promise<MigrationRun> {
  const { app, rules = AT_START } = options;
  refuse("file-name", problems);
  // The usual start: nothing to do, and the role may only read here.
  const { pending, unknown } = planMigrations(files, await appliedMigrations(client, app));
  if (pending.length === 0) return { app, ran: [], unknown };
  refuse("refused", pending.flatMap(({ name, text }) => lint(name, text)).filter(({ rule }) => rules.includes(rule)));
  try {
    return await client.transaction((tx) => transaction(tx, files, options));
  } catch (error) {
    if (!(error instanceof MigrationError) || error.code !== "not-allowed") throw error;
    // Whoever may do it may just have done it.
    const now = planMigrations(files, await appliedMigrations(client, app));
    if (now.pending.length === 0) return { app, ran: [], unknown: now.unknown };
    const names = now.pending.map(({ name }) => name);
    throw new MigrationError("not-allowed", `migrations are missing (${names.join(", ")}) and this role may not change the schema (${reason(error.cause)})`, {
      cause: error.cause,
      sqlstate: "42501",
      pending: names,
    });
  }
}

function refuse(code: "file-name" | "refused", findings: readonly Finding[]): void {
  if (findings[0]) throw new MigrationError(code, findings.map(describeFinding).join("\n"), { findings, file: findings[0].file });
}

/** On one connection, between `begin` and `commit`. */
async function transaction(tx: MigrationSession, files: readonly Migration[], { app, hooks = {}, waitMs = 60_000, lockMs = 5_000 }: MigrationOptions): Promise<MigrationRun> {
  await hooks.begin?.(tx);
  await set(tx, "lock_timeout", `${waitMs}ms`);
  await tx.query("select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))", [`migrations:${app}`]);
  // Waiting longer for a table would hold up every query behind us.
  await set(tx, "lock_timeout", `${lockMs}ms`);
  try {
    await tx.query(`create table if not exists app_migrations (
      app text not null, name text not null, checksum text not null,
      applied_at timestamptz not null default now(), primary key (app, name))`);
  } catch (error) {
    // The transaction has failed: outside of it, runMigrations looks what is missing.
    throw sqlState(error) === "42501" ? new MigrationError("not-allowed", reason(error), { cause: error }) : error;
  }
  // Another run may have been first.
  const before = await history(tx, app);
  const { pending, unknown } = planMigrations(files, before);
  const start = await session(tx);
  const ran: { name: string; checksum: string; ms: number }[] = [];
  for (const { name, checksum, text } of pending) {
    const from = performance.now();
    try {
      // Postgres itself refuses a COMMIT or END inside EXECUTE, so no file can leave the transaction.
      await set(tx, "app.migration", text);
      await tx.query("do $$ begin execute pg_catalog.current_setting('app.migration'); end $$");
    } catch (error) {
      throw failed(`migration ${name} failed, nothing was changed`, error, name);
    }
    await unchanged(tx, start, `migration ${name} failed, nothing was changed`, name);
    await tx.query("insert into app_migrations (app, name, checksum) values ($1, $2, $3)", [app, name, checksum]);
    ran.push({ name, checksum, ms: Math.round(performance.now() - from) });
  }

  // What the files deferred to the commit runs now, so that the checks see its effects.
  try {
    await tx.query("set constraints all immediate");
    await tx.query("close all");
  } catch (error) {
    throw failed("a deferred trigger or constraint of the migrations failed, nothing was changed", error);
  }
  await unchanged(tx, start, "a deferred trigger of the migrations failed, nothing was changed");
  await verify(tx, app, [...before, ...ran]);
  await hooks.beforeCommit?.(tx, pending);
  // The last statement, for two reasons. A trigger can defer itself again, up
  // to the commit: it can no longer write then, and cannot take this back. And
  // if a hook swallowed an error, this fails, where a COMMIT would only answer
  // ROLLBACK, which a client may take for success.
  await tx.query("set transaction read only");
  return { app, ran, unknown };
}

/** For this transaction only. */
const set = (tx: MigrationSession, name: string, value: string) => tx.query("select pg_catalog.set_config($1, $2, true)", [name, value]);

interface Session {
  readonly role: string;
  readonly path: string;
}

/** What would change the meaning of whatever comes next. No name here depends on the search_path. */
const session = async (tx: MigrationSession) =>
  (await tx.query<Session>("select current_user as role, pg_catalog.current_setting('search_path') as path")).rows[0];

async function unchanged(tx: MigrationSession, start: Session | undefined, what: string, file?: string): Promise<void> {
  const now = await session(tx);
  if (now?.role === start?.role && now?.path === start?.path) return;
  const text = (each: Session | undefined) => `role ${each?.role} and search_path ${each?.path}`;
  throw new MigrationError("session", `${what}: it leaves ${text(now)} behind, not ${text(start)}. Name the schema in the statements`, file === undefined ? {} : { file });
}

/** The table is the plain one made above, so that reading it runs no code of a file, and it holds what ran. */
async function verify(tx: MigrationSession, app: string, expected: readonly AppliedMigration[]): Promise<void> {
  const { rows } = await tx.query<{ columns: string }>(`
    select pg_catalog.string_agg(a.attname, ',' order by a.attnum) as columns
    from pg_catalog.pg_class c join pg_catalog.pg_attribute a on a.attrelid = c.oid
    where c.oid = pg_catalog.to_regclass('app_migrations')
      and c.relkind = 'r' and c.relpersistence = 'p' and not c.relhasrules and not c.relhastriggers and not c.relrowsecurity
      and a.attname in ('app', 'name', 'checksum') and a.atttypid = 'pg_catalog.text'::pg_catalog.regtype`);
  const key = ({ name, checksum }: AppliedMigration) => `${name} ${checksum}`;
  if (rows[0]?.columns === "app,name,checksum") {
    const found = (await history(tx, app)).map(key).toSorted();
    if (found.join() === expected.map(key).toSorted().join()) return;
  }
  throw new MigrationError("history", "a migration changed the table app_migrations, which remembers what ran. Nothing was changed.");
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

function failed(what: string, cause: unknown, file?: string): MigrationError {
  const sqlstate = sqlState(cause);
  return new MigrationError("failed", `${what}: ${reason(cause)}`, { cause, ...(sqlstate === undefined ? {} : { sqlstate }), ...(file === undefined ? {} : { file }) });
}

/** Of the error, or of the one it wraps. Every client gives Postgres's own errors a severity, and those of the system none. */
function sqlState(error: unknown): string | undefined {
  for (let each = error; each instanceof Error; each = each.cause) {
    const { code } = each as { code?: unknown };
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && "severity" in each) return code;
  }
  return undefined;
}
