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
import { AT_START, LIMITS, lint } from "./lint.ts";

/**
 * What ran for `app` so far, or nothing where the table is not there yet.
 * With a client it reads in a read-only transaction of its own, otherwise in
 * the transaction it is given. Nothing of what a file made runs while it
 * reads; still, never read with a login that may do more than the files' own.
 */
export async function appliedMigrations(db: MigrationSession | MigrationClient, app: string): Promise<AppliedMigration[]> {
  if ("transaction" in db) {
    return db.transaction(async (tx) => {
      await tx.query("set transaction read only");
      return appliedMigrations({ query: (text, values) => tx.query(text, values) }, app);
    });
  }
  const { path, schemas } = await session(db);
  await set(db, "search_path", OURS);
  const table = await look(db, schemas);
  const rows = table?.oid == null ? [] : of(app, await history(db, usable(table)));
  await set(db, "search_path", path);
  return rows;
}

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
  refuse("refused", pending.flatMap(({ name, text }) => lint(name, text)).filter(({ rule }) => rules.includes(rule) || LIMITS.includes(rule)));
  try {
    return await client.transaction((tx) => transaction(tx, files, options));
  } catch (error) {
    if (!(error instanceof MigrationError) || error.code !== "not-allowed") throw error;
    // Whoever may do it may just have done it.
    const now = planMigrations(files, await appliedMigrations(client, app));
    if (now.pending.length === 0) return { app, ran: [], unknown: now.unknown };
    const names = now.pending.map(({ name }) => name);
    throw new MigrationError("not-allowed", `migrations are missing (${names.join(", ")}) and this role may not change the schema (${error.message})`, {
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
async function transaction(tx: MigrationSession, files: readonly Migration[], { app, hooks = {}, strictSettings = false, waitMs = 60_000, lockMs = 5_000 }: MigrationOptions): Promise<MigrationRun> {
  const { path: given } = await session(tx);
  await set(tx, "search_path", OURS);
  await hooks.begin?.(tx);
  const { path: begun } = await session(tx);
  const path = begun === OURS ? given : begun;

  await set(tx, "lock_timeout", `${waitMs}ms`);
  await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`migrations:${app}`]);
  // Waiting longer for a table would hold up every query behind us.
  await set(tx, "lock_timeout", `${lockMs}ms`);
  await set(tx, "search_path", path);
  const start = await session(tx);
  await set(tx, "search_path", OURS);
  const table = await own(tx, start);
  const settings = await stored(tx, strictSettings);

  // Another run may have been first.
  const before = await history(tx, table);
  const { pending, unknown } = planMigrations(files, of(app, before));
  const ran: { name: string; checksum: string; ms: number }[] = [];

  /** After SQL of a file ran: everything is as it was, but for what the file is for. From here on the search_path is ours again. */
  const verify = async (what: string, file?: string) => {
    const now = await session(tx);
    await set(tx, "search_path", OURS);
    const refuse = (code: "session" | "history", why: string) => new MigrationError(code, `${what}: ${why}`, file === undefined ? {} : { file });
    if (now.role !== start.role || now.path !== start.path) {
      const text = ({ role, path: at }: Session) => `role ${role} and search_path ${at}`;
      throw refuse("session", `it leaves ${text(now)} behind, not ${text(start)}. Name the schema in the statements`);
    }
    if ((await stored(tx, strictSettings)) !== settings) {
      const which = strictSettings ? "" : `, one of ${IDENTITY.join(", ")}`;
      throw refuse("session", `it changes a stored setting of role ${start.role} or of the database (ALTER ... SET)${which}, which later sessions start with`);
    }
    // Looked up again: it must also be the table that the next run will find.
    const found = await look(tx, now.schemas);
    // By its name as well, for our statements say it: a schema can be renamed, and another one take its place.
    if (found?.oid !== table.oid || found.schema !== table.schema) throw refuse("history", "app_migrations, which remembers what ran, is another table now");
    if (found.odd !== "") throw refuse("history", `it changed app_migrations, which remembers what ran: ${found.odd}`);
    if (!holds(await history(tx, table), before, app, ran)) throw refuse("history", "it changed the rows of app_migrations, which remember what ran");
  };

  for (const { name, checksum, text } of pending) {
    const from = performance.now();
    const what = `migration ${name} failed, nothing was changed`;
    try {
      await set(tx, "app.migration", text);
      await set(tx, "search_path", path);
      // Postgres itself refuses a COMMIT or END inside EXECUTE, so no file can leave the transaction.
      await tx.query("do $$ begin execute pg_catalog.current_setting('app.migration'); end $$");
    } catch (error) {
      throw failed(what, error, name);
    }
    await verify(what, name);
    await tx.query(`insert into ${table.name} (app, name, checksum) values ($1, $2, $3)`, [app, name, checksum]);
    ran.push({ name, checksum, ms: Math.round(performance.now() - from) });
  }

  // What the files deferred to the commit runs now, so that the checks see its effects.
  const what = "a deferred trigger or constraint of the migrations failed, nothing was changed";
  try {
    await set(tx, "search_path", path);
    await tx.query("set constraints all immediate");
    await tx.query("close all");
  } catch (error) {
    throw failed(what, error);
  }
  await verify(what);
  await hooks.beforeCommit?.(tx, pending);
  // The last statement, for two reasons. A trigger can defer itself again, up
  // to the commit: it can no longer write then, and cannot take this back. And
  // if a hook swallowed an error, this fails, where a COMMIT would only answer
  // ROLLBACK, which a client may take for success.
  await tx.query("set transaction read only");
  return { app, ran, unknown };
}

/**
 * The search_path of every statement of ours. A file can make an operator or a
 * function that fits our arguments better than the one of Postgres, and a
 * temporary table or type is found before all others, unless pg_temp is named.
 * The files, and what they deferred, run with the caller's.
 */
const OURS = "pg_catalog, pg_temp";

/** For this transaction only. */
const set = (tx: MigrationSession, name: string, value: string) => tx.query("select pg_catalog.set_config($1, $2, true)", [name, value]);

interface Session {
  readonly role: string;
  readonly path: string;
  /** The schemas of the path that are there, as JSON. */
  readonly schemas: string;
}

/** Asked with the search_path of a file, so nothing here may depend on it: no operator, and each name with its schema. */
async function session(tx: MigrationSession): Promise<Session> {
  const { rows } = await tx.query<Session>(`select current_user as role, pg_catalog.current_setting('search_path') as path,
    pg_catalog.array_to_json(pg_catalog.current_schemas(false))::pg_catalog.text as schemas`);
  if (rows[0] === undefined) throw new Error("the database client returned no row");
  return rows[0];
}

/** The settings that decide what a name means, who a session is, and whose code it loads. */
const IDENTITY = ["search_path", "role", "session_authorization", "local_preload_libraries", "session_preload_libraries"];

/** What later sessions of this role start with, as one text: all of it, or only `IDENTITY`. */
async function stored(tx: MigrationSession, all: boolean): Promise<string> {
  const { rows } = await tx.query<{ text: string }>(
    `select coalesce(string_agg(concat_ws(' ', s.setdatabase, s.setrole, v.setting), ' ' order by s.setdatabase, s.setrole, v.setting), '') as text
    from pg_db_role_setting s cross join lateral unnest(s.setconfig) v(setting)
    where (s.setrole in (select r.oid from pg_roles r where r.rolname in (current_user, session_user))
        or s.setrole = 0 and s.setdatabase = (select d.oid from pg_database d where d.datname = current_database()))
      and ($1 = 'all' or lower(split_part(v.setting, '=', 1)) = any (string_to_array($1, ' ')))`,
    [all ? "all" : IDENTITY.join(" ")],
  );
  return rows[0]?.text ?? "";
}

interface Table {
  /** With its schema, quoted, for a statement. */
  readonly name: string;
  readonly schema: string;
  /** Null: not there yet. */
  readonly oid: string | null;
  readonly role: string;
  /** May this role make tables in the schema, and read the columns? */
  readonly creates: boolean;
  readonly reads: boolean | null;
  /** What it has and the runner did not make: it could run code or hide rows while we read. Empty if nothing. */
  readonly odd: string;
}

// Without quotes below: `quote_all_identifiers` adds some.
const COLUMNS = "app text not null, applied_at timestamp with time zone not null, checksum text not null, name text not null";

/** Where `app_migrations` is, or will be, by the catalog alone: the table itself is not touched. */
async function look(tx: MigrationSession, schemas: string): Promise<Table | undefined> {
  const { rows } = await tx.query<Table>(
    `with t as (
      select n.oid as schema_oid, n.nspname, c.oid, c.relkind, c.relpersistence
      from json_array_elements_text($1::text::json) with ordinality s(name, place)
      join pg_namespace n on n.nspname = s.name and n.nspname <> 'pg_catalog' and n.oid <> pg_my_temp_schema()
      left join pg_class c on c.relnamespace = n.oid and c.relname = 'app_migrations'
      order by c.oid is null, s.place limit 1
    )
    select quote_ident(nspname) || '.app_migrations' as name, nspname::text as schema, oid::text as oid, quote_ident(current_user) as role,
      has_schema_privilege(schema_oid, 'CREATE') as creates,
      (select bool_and(has_column_privilege(t.oid, a.attnum, 'SELECT')) from pg_attribute a
        where a.attrelid = t.oid and a.attname in ('app', 'name', 'checksum')) as reads,
      concat_ws(', ',
        case when relkind <> 'r' or relpersistence <> 'p' then 'not an ordinary table' end,
        case when $2 <> (select coalesce(string_agg(
            concat_ws(' ', a.attname, replace(format_type(a.atttypid, a.atttypmod), '"', ''), case when a.attnotnull then 'not null' end,
              case when a.attgenerated <> '' or a.attidentity <> '' then 'generated' end,
              case when a.attcollation <> y.typcollation then 'collate' end), ', ' order by a.attname), '')
          from pg_attribute a join pg_type y on y.oid = a.atttypid
          where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped) then 'other columns' end,
        case when exists (select from pg_attrdef d where d.adrelid = t.oid and replace(pg_get_expr(d.adbin, d.adrelid), '"', '') <> 'now()') then 'another default' end,
        case when not exists (select from pg_constraint k where k.conrelid = t.oid and k.contype = 'p'
          and replace(pg_get_constraintdef(k.oid), '"', '') = 'PRIMARY KEY (app, name)') then 'another primary key' end,
        case when exists (select from pg_constraint k where k.conrelid = t.oid and k.contype not in ('p', 'n')) then 'a constraint' end,
        case when exists (select from pg_index i where i.indrelid = t.oid and not i.indisprimary) then 'an index' end,
        case when exists (select from pg_statistic_ext e where e.stxrelid = t.oid) then 'extended statistics' end,
        case when exists (select from pg_trigger g where g.tgrelid = t.oid) then 'a trigger' end,
        case when exists (select from pg_rewrite w where w.ev_class = t.oid) then 'a rule' end,
        case when exists (select from pg_inherits h where t.oid in (h.inhrelid, h.inhparent)) then 'inheritance' end,
        case when row_security_active(t.oid) then 'row security for this role' end) as odd
    from t`,
    [schemas, COLUMNS],
  );
  return rows[0];
}

/** The table, if it can be read without running anything but Postgres's own code. */
function usable(table: Table): Table {
  if (table.reads === false) {
    throw new MigrationError(
      "unreadable-history",
      `this role cannot see which migrations ran. As the owner of the table: grant select on app_migrations to ${table.role}`,
      { sqlstate: "42501" },
    );
  }
  if (table.odd === "") return table;
  throw new MigrationError(
    "history",
    `${table.name}, which remembers what ran, is not as the runner made it: ${table.odd}. It is not read, because that could run code or hide rows. As its owner, take back what was added (drop it, or alter table ${table.name} disable row level security), then start again.`,
  );
}

/** Our table, made if it is missing, and until the commit nobody else can change more than its rows. */
async function own(tx: MigrationSession, { path, schemas }: Session): Promise<Table> {
  const found = await look(tx, schemas);
  // As the first schema it would make every table of the files a temporary one.
  if (found === undefined || schemas.startsWith('["pg_temp')) {
    throw new MigrationError("session", `the search_path ${path} of this role begins with no schema that is there and lasts. Set another one, then start again`);
  }
  if (!found.creates) throw new MigrationError("not-allowed", `permission denied for schema ${found.schema}`);
  if (found.oid !== null) usable(found);
  else {
    await tx.query(`create table if not exists ${found.name} (
      app text not null, name text not null, checksum text not null,
      applied_at timestamptz not null default now(), primary key (app, name))`);
  }
  try {
    await tx.query(`lock table only ${found.name} in row exclusive mode`);
  } catch (error) {
    throw sqlState(error) === "42501" ? new MigrationError("not-allowed", reason(error), { cause: error }) : error;
  }
  const table = await look(tx, schemas);
  if (table === undefined || table.schema !== found.schema) throw new Error(`${found.name} is gone`);
  return usable(table);
}

interface Row extends AppliedMigration {
  readonly app: string;
}

/** The rows of every app. Only for a table that is `usable`. */
const history = async (tx: MigrationSession, { name }: Table) => (await tx.query<Row>(`select app, name, checksum from ${name}`)).rows;

const of = (app: string, rows: readonly Row[]): AppliedMigration[] =>
  rows.flatMap((row) => (row.app === app ? [{ name: row.name, checksum: row.checksum }] : [])).toSorted((a, b) => (a.name < b.name ? -1 : 1));

/** For this app exactly what was there and what ran since. For the others at least what was there: they may run meanwhile. */
function holds(found: readonly Row[], before: readonly Row[], app: string, ran: readonly AppliedMigration[]): boolean {
  const key = (row: Row) => JSON.stringify([row.app, row.name, row.checksum]);
  const keys = new Set(found.map(key));
  const expected = [...before, ...ran.map(({ name, checksum }) => ({ app, name, checksum }))];
  return expected.every((row) => keys.has(key(row))) && of(app, found).length === of(app, expected).length;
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
