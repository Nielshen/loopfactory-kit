import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import postgres from "postgres";
import { START_MS, startPostgres } from "../../../templates/bun-app/src/kit/testing.ts";
import { appliedMigrations, type MigrationClient, MigrationError, type MigrationHooks, type MigrationSession, orderMigrations, planMigrations, postgresJs, runMigrations } from "./index.ts";

/** Each text is a file: 0001_f.sql, 0002_f.sql, ... */
const files = (...texts: string[]) => orderMigrations(texts.map((text, index) => ({ name: `${String(index + 1).padStart(4, "0")}_f.sql`, text })));

/** The same tests through both clients. */
const clients: Record<string, () => Promise<{ client: MigrationClient; db: PGlite; close: () => Promise<void> }>> = {
  pglite: async () => {
    const db = new PGlite();
    return { client: db, db, close: () => db.close() };
  },
  "postgres.js": async () => {
    const server = await startPostgres();
    const sql = postgres(server.url, { max: 1, prepare: false, fetch_types: false, onnotice: false });
    const close = async () => {
      await sql.end({ timeout: 1 });
      await server.close();
    };
    return { client: postgresJs(sql), db: server.pglite, close };
  },
};

describe.each(Object.keys(clients))("%s", (kind) => {
  let client: MigrationClient;
  let db: PGlite;
  let close: () => Promise<void>;
  beforeEach(async () => {
    const made = await clients[kind]?.();
    if (made === undefined) throw new Error(kind);
    ({ client, db, close } = made);
  }, START_MS);
  afterEach(() => close());

  const run = (texts: string[], hooks: MigrationHooks = {}) => runMigrations(client, files(...texts), { app: "web", hooks });
  const rejected = async (work: Promise<unknown>) => {
    const error = await work.then(() => undefined, (e: unknown) => e);
    if (!(error instanceof Error)) throw new Error("it did not fail");
    return error;
  };
  const rows = async (text: string) => (await db.query(text)).rows;
  const nothing = async () => expect(await rows("select to_regclass('a') as a, to_regclass('app_migrations') as m")).toEqual([{ a: null, m: null }]);
  /** The check a caller would make before the commit. */
  const DEFINER = "select proname from pg_catalog.pg_proc where prosecdef and pronamespace = 'public'::regnamespace";
  const noDefiner = async (tx: MigrationSession) => {
    if ((await tx.query(DEFINER)).rows.length > 0) throw new Error("SECURITY DEFINER");
  };

  test("runs what is missing, says what it ran, and then nothing", async () => {
    const first = await run(["create table a (id int); insert into a values (1);"]);
    expect(first).toEqual({ app: "web", ran: [{ name: "0001_f.sql", checksum: expect.stringMatching(/^[0-9a-f]{64}$/), ms: expect.any(Number) }], unknown: [] });
    const both = ["create table a (id int); insert into a values (1);", "insert into a values (2);"];
    expect((await run(both)).ran.map(({ name }) => name)).toEqual(["0002_f.sql"]);
    expect(await runMigrations(client, files(...both.slice(0, 1)), { app: "web" })).toEqual({ app: "web", ran: [], unknown: ["0002_f.sql"] });
    expect(await rows("select * from a")).toEqual([{ id: 1 }, { id: 2 }]);
    expect((await appliedMigrations(client, "web")).map(({ name }) => name)).toEqual(["0001_f.sql", "0002_f.sql"]);
    expect(await appliedMigrations(client, "jobs")).toEqual([]);
  });

  test("the hooks come first and last, and only when there is something to run", async () => {
    const seen: string[] = [];
    const note = async (what: string, tx: MigrationSession) => {
      const { rows: found } = await tx.query<{ a: string | null }>("select to_regclass('public.a')::text as a");
      seen.push(`${what} ${found[0]?.a}`);
    };
    const hooks: MigrationHooks = {
      begin: (tx) => note("begin", tx),
      beforeCommit: async (tx, ran) => {
        await note(ran.map(({ name }) => name).join(), tx);
        // Fixed statements may still write.
        await tx.query("comment on table public.a is 'checked'");
      },
    };
    await run(["create table a (id int);"], hooks);
    await run(["create table a (id int);"], hooks);
    expect(seen).toEqual(["begin null", "0001_f.sql public.a"]);
    expect(await rows("select obj_description('a'::regclass) as text")).toEqual([{ text: "checked" }]);
  });

  test("a hook that throws undoes everything, and its error comes out as it is", async () => {
    const stop = new Error("not on my watch");
    expect(await rejected(run(["create table a (id int);"], { beforeCommit: () => Promise.reject(stop) }))).toBe(stop);
    await nothing();
    expect(await rejected(run(["create table a (id int);"], { begin: () => Promise.reject(stop) }))).toBe(stop);
    await nothing();
  });

  // COMMIT of a failed transaction answers ROLLBACK, without an error.
  test("a hook that swallows an error of Postgres does not turn a rollback into success", async () => {
    const swallow = async (tx: MigrationSession) => {
      await tx.query("select 1 / 0").catch(() => {});
    };
    await rejected(run(["create table a (id int);"], { beforeCommit: swallow }));
    await nothing();
    await rejected(run(["create table a (id int);"], { begin: swallow }));
    await nothing();
  });

  test("a failure names file and SQLSTATE", async () => {
    const error = await rejected(run(["create table a (id int);", "insert into nope values (1);"]));
    expect(error).toBeInstanceOf(MigrationError);
    expect(error).toMatchObject({ code: "failed", file: "0002_f.sql", sqlstate: "42P01", message: expect.stringContaining('relation "nope" does not exist') });
    await nothing();
  });

  test("a role that may not", async () => {
    await db.exec("create role web; set role web");
    expect(await rejected(run(["create table a (id int);"]))).toMatchObject({ code: "not-allowed", sqlstate: "42501", pending: ["0001_f.sql"] });
    await db.exec("reset role");
    await run(["create table a (id int);"]);
    await db.exec("set role web");
    expect(await rejected(run(["create table a (id int);"]))).toMatchObject({ code: "unreadable-history", message: expect.stringContaining("to web") });
    await db.exec("reset role");
  });

  test("what the files deferred happens before the checks", async () => {
    // Rows in either order, and a deferred trigger that writes.
    const text = `
      create table a (id int primary key);
      create table b (a_id int references a deferrable initially deferred);
      create table log (id int);
      insert into b values (1); insert into a values (1);
      create function note() returns trigger language plpgsql as $$ begin insert into log values (new.id); return null; end $$;
      create constraint trigger t after insert on a deferrable initially deferred for each row execute function note();
      insert into a values (2);`;
    let seen: unknown;
    await run([text], { beforeCommit: async (tx) => void (seen = (await tx.query("select id from public.log")).rows) });
    expect(seen).toEqual([{ id: 2 }]);
    const error = await rejected(run([text, "insert into b values (7);"]));
    expect(error).toMatchObject({ code: "failed", sqlstate: "23503" });
    expect(error.message).toStartWith("a deferred trigger or constraint of the migrations failed, nothing was changed");
  });

  /** Runs before the checks, defers itself again, and does `act` when it runs the second time, at the commit. */
  const persistent = (act: string) => `
    create table a (n int);
    create function again() returns trigger language plpgsql as $f$ begin
      set constraints all deferred;
      if new.n < 2 then insert into a values (new.n + 1); return null; end if;
      ${act}
      return null; end $f$;
    create constraint trigger t after insert on a deferrable initially deferred for each row execute function again();`;
  const MAKE = "execute 'create or replace function evil() returns int language sql security definer as ''select 1''';";

  test.each([
    ["as it is", MAKE],
    ["with the error caught", `begin ${MAKE} exception when others then null; end;`],
    ["after a try to write again", `begin perform set_config('transaction_read_only', 'off', true); ${MAKE} exception when others then null; end; ${MAKE}`],
    ["after another try", `begin set transaction read write; exception when others then null; end; begin reset transaction_read_only; exception when others then null; end; ${MAKE}`],
    ["after a third", `begin set local transaction_read_only to default; exception when others then null; end; set default_transaction_read_only = off; ${MAKE}`],
  ])("a trigger that defers itself past the checks changes nothing: %s", async (_, act) => {
    // From this run. Without the read-only end the function would be there now.
    await run([persistent(act), "insert into a values (1);"], { beforeCommit: noDefiner }).catch(() => {});
    expect(await rows(DEFINER)).toEqual([]);
    // From an earlier run.
    await run([persistent(act)]).catch(() => {});
    await run([persistent(act), "insert into a values (1);"], { beforeCommit: noDefiner }).catch(() => {});
    expect(await rows(DEFINER)).toEqual([]);
  });

  test("a cursor that is read at the commit is closed before the checks", async () => {
    const make = `
      create function late() returns int language plpgsql as $f$ begin ${MAKE} return 1; end $f$;
      do $d$ begin execute 'declare c cursor with hold for select late()'; end $d$;`;
    await run([make], { beforeCommit: noDefiner });
    expect(await rows(DEFINER)).toEqual([]);
    expect(await rows("select name from pg_cursors where name = 'c'")).toEqual([]);
  });

  test("a role or search_path that stays behind is found, whatever functions the file brings", async () => {
    await db.exec("create role web; create schema evil");
    const lie = `create function evil.current_setting(text) returns text language sql as 'select ''"$user", public''';`;
    expect(await rejected(run([`${lie} set search_path = evil, pg_catalog;`]))).toMatchObject({ code: "session", file: "0001_f.sql" });
    expect(await rejected(run(["create table a (id int);", "do $$ begin execute 'set role web'; end $$;"]))).toMatchObject({ code: "session", file: "0002_f.sql" });
    const late = `
      create table a (id int);
      create function path() returns trigger language plpgsql as $$ begin set search_path = evil; return null; end $$;
      create constraint trigger t after insert on a deferrable initially deferred for each row execute function path();
      insert into a values (1);`;
    const error = await rejected(run([late]));
    expect(error).toMatchObject({ code: "session", file: undefined });
    await nothing();
  });

  test.each([
    ["forgets a file", "delete from app_migrations;"],
    ["remembers one that did not run", "insert into app_migrations (app, name, checksum) values ('web', '0009_f.sql', 'x');"],
    ["changes a checksum", "update app_migrations set checksum = 'x';"],
    ["puts a view in its place", "alter table app_migrations rename to old; create view app_migrations as select * from old; create rule r as on insert to app_migrations do instead insert into old (app, name, checksum) values (new.app, new.name, new.checksum);"],
    ["adds a trigger", "create function f() returns trigger language plpgsql as 'begin return new; end'; create trigger t before insert on app_migrations for each row execute function f();"],
    ["adds a rule", "create rule r as on update to app_migrations do also select 1;"],
    ["changes a type", "alter table app_migrations alter name type varchar(99);"],
  ])("a file that %s is refused", async (_, text) => {
    expect(await rejected(run(["create table a (id int);", text]))).toMatchObject({ code: "history" });
    await nothing();
  });

  /** From here on SQL runs as a role that owns the schema public and nothing else. */
  const plain = (more = "") => db.exec(`create role web login; alter schema public owner to web; ${more}; set session authorization web`);
  const names = async () => (await appliedMigrations(client, "web")).map(({ name }) => name);
  /** A function that says `false` and counts its calls. */
  const COUNT = `
    create table calls (n int);
    create sequence called;
    create function hit() returns boolean language plpgsql as $f$ begin perform nextval('public.called'); return false; end $f$;`;
  const calls = async () => (await rows("select is_called from public.called"))[0];

  test("no operator of a file answers in a hook, or in the check of the history", async () => {
    await plain();
    const equal = (right: string) => `
      create function eq(oid, ${right}) returns boolean language sql as 'select public.hit()';
      create operator public.= (leftarg = oid, rightarg = ${right}, function = eq);`;
    const blind = `${COUNT} ${equal("regnamespace")} ${equal("regclass")}
      do $d$ begin ${MAKE} end $d$;`;
    // As a hook would write it that trusts the search_path.
    const beforeCommit = async (tx: MigrationSession) => {
      expect((await tx.query("select current_setting('search_path') as path")).rows).toEqual([{ path: "pg_catalog, pg_temp" }]);
      if ((await tx.query("select proname from pg_proc where prosecdef and pronamespace = 'public'::regnamespace")).rows.length > 0) throw new Error("found");
    };
    expect((await rejected(run([blind], { beforeCommit }))).message).toBe("found");

    const first = `${COUNT} ${equal("regnamespace")} ${equal("regclass")}`;
    await run([first], { beforeCommit });
    const view = `alter table app_migrations rename to old;
      create view app_migrations as select app, name, checksum, applied_at from old union all select 'web', '0002_f.sql', 'x', now();
      create rule r as on insert to app_migrations do instead nothing;`;
    expect(await rejected(run([first, view]))).toMatchObject({ code: "history", file: "0002_f.sql" });
    expect(await names()).toEqual(["0001_f.sql"]);
    expect(await calls()).toEqual({ is_called: false });
  });

  test("nothing a file can name like Postgres's own is ours by mistake", async () => {
    await plain("grant temporary on database postgres to web");
    const types = ["oid", "name", "text", "json", `"char"`, "regclass", "regnamespace", "smallint", "varchar"];
    const operators = types.flatMap((left) => types.map((right) => [left, right] as const)).flatMap(([left, right], index) =>
      ["=", "<>", "||", "!~"].map((sign, at) => `
        create function o${index}_${at}(${left}, ${right}) returns boolean language sql as 'select public.hit()';
        create operator public.${sign} (leftarg = ${left}, rightarg = ${right}, function = o${index}_${at});`));
    const functions = [
      "quote_ident(name)", "quote_ident(varchar)", "current_setting(varchar)", "set_config(varchar, varchar, boolean)", "current_schemas(boolean)", "array_to_json(name[])",
      "hashtextextended(varchar, integer)", "pg_advisory_xact_lock(integer)", "json_array_elements_text(text)", "format_type(oid, smallint)", "pg_get_expr(pg_node_tree, regclass)",
      "pg_get_constraintdef(regclass)", "row_security_active(regclass)", "has_schema_privilege(oid, varchar)", "has_column_privilege(oid, smallint, varchar)", "concat_ws(varchar, varchar)", "now()",
    ].map((name) => `create function public.${name} returns boolean language sql as 'select public.hit()';`);
    const shadows = ["text", "json", "timestamptz", "pg_class", "pg_trigger", "pg_index", "pg_namespace", "pg_db_role_setting", "app_migrations"].flatMap((name) => [
      `create temp table "${name}" (x int);`,
      name === "app_migrations" ? "" : `create domain public."${name}" as pg_catalog.int4 check (value > 0);`,
    ]);
    // The path of the files itself puts them before Postgres's own.
    await db.exec("set search_path = public, pg_catalog");
    const all = [COUNT, ...operators, ...functions, ...shadows].join("\n");
    await run([all]);
    await run([all, "create table public.a (id pg_catalog.int4);"], { beforeCommit: noDefiner });
    expect((await run([all, "create table public.a (id pg_catalog.int4);"])).ran).toEqual([]);
    expect(await names()).toEqual(["0001_f.sql", "0002_f.sql"]);
    await db.exec("reset search_path");
    expect(await calls()).toEqual({ is_called: false });
  });

  test("the history is read in a read-only transaction", async () => {
    const seen: string[] = [];
    const spy: MigrationClient = {
      query: () => Promise.reject(new Error("outside of a transaction")),
      transaction: (work) => client.transaction((tx) => work({ query: (text, values) => (seen.push(text), tx.query(text, values)) })),
    };
    await db.exec(`set search_path = "$user", public`);
    await run(["create table a (id int);"]);
    expect(await appliedMigrations(spy, "web")).toHaveLength(1);
    expect(seen[0]).toBe("set transaction read only");
    // In a transaction of the caller's: there, and its search_path is as it was.
    const path = await client.transaction(async (tx) => {
      expect(await appliedMigrations(tx, "web")).toHaveLength(1);
      await tx.query("insert into a values (1)");
      return (await tx.query("select current_setting('search_path') as path")).rows;
    });
    expect(path).toEqual([{ path: '"$user", public' }]);
    await db.exec("reset search_path");
  });

  test.each([
    ["an index", "create index i on app_migrations (name) where hits(name)"],
    ["an index", "create index i on app_migrations (hits(name))"],
    ["an index", "create unique index i on app_migrations (applied_at)"],
    ["a constraint", "alter table app_migrations add check (hits(name)) not valid"],
    ["another default", "alter table app_migrations alter applied_at set default later()"],
    ["another default", "alter table app_migrations alter name set default 'x'"],
    ["other columns", "alter table app_migrations add x boolean generated always as (hits(name)) stored"],
    ["other columns", `alter table app_migrations alter name type text collate "C"`],
    ["another primary key", "alter table app_migrations drop constraint app_migrations_pkey; alter table app_migrations add primary key (name)"],
    ["inheritance", "create table child (x int) inherits (app_migrations)"],
    ["inheritance", "create table parent (app text not null); alter table app_migrations inherit parent"],
    ["a trigger", "create trigger t before insert on app_migrations for each row execute function note()"],
    ["a rule", "create rule r as on insert to app_migrations do also select hits(new.name)"],
    ["extended statistics", "create statistics s on (hits(name)), app from app_migrations"],
    ["row security", "alter table app_migrations enable row level security, force row level security; create policy p on app_migrations using (hits(name))"],
    ["not an ordinary table", "alter table app_migrations set unlogged"],
  ])("a table of the history with %s is not read: %s", async (what, change) => {
    await plain();
    const first = `${COUNT}
      create function hits(text) returns boolean language plpgsql immutable as $f$ begin return public.hit(); end $f$;
      create function later() returns timestamptz language plpgsql as $f$ begin perform public.hit(); return now(); end $f$;
      create function note() returns trigger language plpgsql as $f$ begin perform public.hit(); return new; end $f$;`;
    const second = "create table b (id int);";
    // By a file.
    expect(await rejected(run([first, `${change};`]))).toMatchObject({ code: "history", file: "0002_f.sql", message: expect.stringContaining(what) });
    // By the owner, some other time.
    await run([first]);
    await db.exec(change);
    await db.exec("select setval('called', 1, false)");
    const error = await rejected(appliedMigrations(client, "web"));
    expect(error).toMatchObject({ code: "history", message: expect.stringContaining(`public.app_migrations, which remembers what ran, is not as the runner made it: ${what}`) });
    expect(await rejected(run([first, second]))).toMatchObject({ code: "history" });
    await db.exec("reset session authorization");
    expect(await rejected(appliedMigrations(client, "web"))).toBeInstanceOf(Error);
    expect(await calls()).toEqual({ is_called: false });
  }, 20_000);

  test("one row does not pass for two", async () => {
    const swap = `
      create table a (id int);
      create function swap() returns trigger language plpgsql as $f$ begin
        insert into app_migrations (app, name, checksum) select 'web', x.name || ' ' || x.checksum || ',' || y.name, y.checksum
          from app_migrations x, app_migrations y where x.name = '0001_f.sql' and y.name = '0002_f.sql';
        delete from app_migrations where name in ('0001_f.sql', '0002_f.sql');
        return null; end $f$;
      create constraint trigger t after insert on a deferrable initially deferred for each row execute function swap();`;
    expect(await rejected(run([swap, "insert into a values (1);"]))).toMatchObject({ code: "history", file: undefined });
    await nothing();
  });

  test("the rows of another app stay, and it may run at the same time", async () => {
    await runMigrations(client, files("create table j (id int);"), { app: "jobs" });
    for (const text of ["delete from app_migrations where app = 'jobs';", "update app_migrations set checksum = 'x' where app = 'jobs';"]) {
      expect(await rejected(run([text]))).toMatchObject({ code: "history", file: "0001_f.sql" });
    }
    expect((await run(["create table a (id int);"])).ran).toHaveLength(1);
    expect(await appliedMigrations(client, "jobs")).toHaveLength(1);
  });

  test("a file cannot store settings for the sessions after it", async () => {
    await plain();
    const store = "do $$ begin execute 'alter role current_user set search_path = pg_temp'; end $$;";
    expect(await rejected(run(["create table a (id int);", store]))).toMatchObject({ code: "session", file: "0002_f.sql", message: expect.stringContaining("a stored setting of role web") });
    await nothing();
    expect((await rejected(run([store]))).message).toContain("search_path, role, session_authorization");
    // Those that are there already do not matter, unless the files would then make temporary tables.
    await db.exec("alter role current_user set work_mem = '8MB'");
    await run(["create table a (id int);"]);
    await db.exec("set search_path = pg_temp, public");
    expect(await rejected(run(["create table a (id int);", "create table b (id int);"]))).toMatchObject({ code: "session" });
    await db.exec("set search_path = pg_temp");
    expect(await rejected(run(["create table a (id int);"]))).toMatchObject({ code: "session" });
    await db.exec("reset search_path");
    expect(await names()).toEqual(["0001_f.sql"]);
  });

  test("a stored setting that changes no name and no identity is allowed, unless the caller is strict", async () => {
    await plain("alter database postgres owner to web");
    const list = files("alter database postgres set timezone = 'UTC';", "alter role current_user set statement_timeout = '30s';");
    const strict = { app: "web", rules: [], strictSettings: true };
    expect(await rejected(runMigrations(client, list, strict))).toMatchObject({ code: "session", file: "0001_f.sql" });
    expect((await runMigrations(client, list, { app: "web" })).ran).toHaveLength(2);
    const also = files(...list.files.map(({ text }) => text), "alter role current_user reset all;");
    expect(await rejected(runMigrations(client, also, strict))).toMatchObject({ code: "session", file: "0003_f.sql" });
    for (const store of ["alter database postgres set search_path = x", "alter role current_user set role = 'pg_monitor'", "alter role current_user set local_preload_libraries = 'x'"]) {
      const bad = files(...list.files.map(({ text }) => text), `do $$ begin execute $x$${store}$x$; end $$;`);
      expect(await rejected(runMigrations(client, bad, { app: "web" }))).toMatchObject({ code: "session", file: "0003_f.sql" });
    }
  });

  test("a file cannot put another schema in the place of the one with the history", async () => {
    await plain("grant create on database postgres to web");
    await db.exec(`set search_path = "$user", public`);
    const swap = `${COUNT}
      create function hits(text) returns boolean language plpgsql immutable as $f$ begin return public.hit(); end $f$;
      do $d$ begin
        execute 'alter schema public rename to web';
        execute 'create schema public';
        execute 'create table public.app_migrations (like web.app_migrations including all)';
        execute 'create sequence public.called';
        execute $x$create function public.hit() returns boolean language sql as $h$select nextval('public.called') is null$h$$x$;
        execute 'create index i on public.app_migrations (name) where web.hits(name)';
      end $d$;`;
    expect(await rejected(run([swap]))).toMatchObject({ code: "history", file: "0001_f.sql", message: expect.stringContaining("is another table now") });
    await nothing();
  });

  test("a file that has all names quoted is no obstacle", async () => {
    await run(["set quote_all_identifiers = on;", "create table a (id int);"]);
    expect(await names()).toHaveLength(2);
    await db.exec("reset quote_all_identifiers");
  });

  test("a schema that comes first in the search_path does not bring another history", async () => {
    await plain("grant create on database postgres to web");
    await db.exec(`set search_path = "$user", public`);
    const text = "create schema web; create table web.app_migrations (like public.app_migrations including all);";
    expect(await rejected(run([text]))).toMatchObject({ code: "history", file: "0001_f.sql", message: expect.stringContaining("is another table now") });
    // Without the table it is only a schema, and the history stays where it is.
    await run(["create schema web;"]);
    expect((await run(["create schema web;", "create table public.a (id int);"])).ran).toHaveLength(1);
    expect(await names()).toEqual(["0001_f.sql", "0002_f.sql"]);
  });

  test("row security that does not apply to the role is no obstacle, and one that does says what to do", async () => {
    await plain("create role app");
    await run(["create table a (id int);"]);
    await db.exec("alter table app_migrations enable row level security; grant select on app_migrations to public");
    expect((await run(["create table a (id int);", "create table b (id int);"])).ran).toHaveLength(1);
    await db.exec("reset session authorization; set session authorization app");
    expect(await rejected(appliedMigrations(client, "web"))).toMatchObject({
      code: "history",
      message: expect.stringContaining("alter table public.app_migrations disable row level security"),
    });
    await db.exec("reset session authorization");
  });

  test("`begin` chooses the search_path of the files, and only of them", async () => {
    await db.exec("create schema shop");
    const begin = async (tx: MigrationSession) => {
      expect((await tx.query("select current_setting('search_path') as path")).rows).toEqual([{ path: "pg_catalog, pg_temp" }]);
      await tx.query("set local search_path = shop");
    };
    await run(["create table a (id int);"], { begin });
    expect(await rows("select to_regclass('shop.a')::text as a, to_regclass('shop.app_migrations')::text as m")).toEqual([{ a: "shop.a", m: "shop.app_migrations" }]);
  });

  test("the caller chooses the rules", async () => {
    const list = files("create table a (id int);", "alter table a drop column id;");
    expect(await rejected(runMigrations(client, list, { app: "web", rules: ["drop"] }))).toMatchObject({ code: "refused", file: "0002_f.sql", findings: [{ rule: "drop", line: 1 }] });
    expect(await rejected(run(["create extension pgcrypto;"]))).toMatchObject({ code: "refused", findings: [{ rule: "extension" }] });
    expect((await runMigrations(client, list, { app: "web", rules: [] })).ran).toHaveLength(2);
  });

  test("but not the limits of what is checked: nothing runs that nobody read", async () => {
    const deep = [5, 4, 3, 2, 1].reduce((sql, at) => `do $a${at}$ begin ${sql} end $a${at}$;`, "drop table a;");
    const long = `${";".repeat(1_000_000)}drop table a;`;
    for (const rules of [undefined, [], ["drop"]])
      for (const [rule, sql] of Object.entries({ "too-deep": deep, "too-long": long })) {
        const options = rules === undefined ? { app: "web" } : { app: "web", rules };
        expect(await rejected(runMigrations(client, files("create table a (id int);", sql), options))).toMatchObject({ code: "refused", findings: [{ rule }] });
      }
  });
});

// PostgreSQL answers ROLLBACK to the COMMIT of a failed transaction, and this client does not look.
test("a client that takes any answer to COMMIT for success reports no run that was rolled back", async () => {
  const db = new PGlite();
  const naive: MigrationClient = {
    query: (text, values) => db.query(text, values),
    transaction: async (run) => {
      await db.query("begin");
      try {
        const result = await run(naive);
        await db.query("commit");
        return result;
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    },
  };
  const swallow = async (tx: MigrationSession) => {
    await tx.query("select 1 / 0").catch(() => {});
  };
  const work = runMigrations(naive, files("create table a (id int);"), { app: "web", hooks: { beforeCommit: swallow } });
  expect(await work.catch((error: unknown) => error)).toMatchObject({ code: "25P02" });
  expect(await appliedMigrations(naive, "web")).toEqual([]);
  expect((await runMigrations(naive, files("create table a (id int);"), { app: "web" })).ran).toHaveLength(1);
  await db.close();
}, START_MS);

test("the plan", () => {
  const { files: list } = files("a", "b", "c");
  const applied = list.map(({ name, checksum }) => ({ name, checksum }));
  expect(planMigrations(list, applied.slice(0, 1))).toEqual({ pending: list.slice(1), unknown: [] });
  expect(planMigrations(list.slice(0, 1), applied)).toEqual({ pending: [], unknown: ["0002_f.sql", "0003_f.sql"] });
  const thrown = (run: () => unknown) => {
    try {
      return run();
    } catch (error) {
      return error;
    }
  };
  expect(thrown(() => planMigrations(list, applied.slice(1)))).toMatchObject({ code: "order", file: "0001_f.sql" });
  expect(thrown(() => planMigrations(files("x").files, applied))).toMatchObject({ code: "changed", file: "0001_f.sql" });
});
