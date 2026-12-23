import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import postgres from "postgres";
import { startPostgres } from "../../../templates/bun-app/src/kit/testing.ts";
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
  });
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
      const { rows: found } = await tx.query<{ a: string | null }>("select to_regclass('a')::text as a");
      seen.push(`${what} ${found[0]?.a}`);
    };
    const hooks: MigrationHooks = {
      begin: (tx) => note("begin", tx),
      beforeCommit: async (tx, ran) => {
        await note(ran.map(({ name }) => name).join(), tx);
        // Fixed statements may still write.
        await tx.query("comment on table a is 'checked'");
      },
    };
    await run(["create table a (id int);"], hooks);
    await run(["create table a (id int);"], hooks);
    expect(seen).toEqual(["begin null", "0001_f.sql a"]);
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
    await run([text], { beforeCommit: async (tx) => void (seen = (await tx.query("select id from log")).rows) });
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
    ["puts another table in front", "create temp table app_migrations (like public.app_migrations including all);"],
    ["puts a view in its place", "alter table app_migrations rename to old; create view app_migrations as select * from old; create rule r as on insert to app_migrations do instead insert into old (app, name, checksum) values (new.app, new.name, new.checksum);"],
    ["adds a trigger", "create function f() returns trigger language plpgsql as 'begin return new; end'; create trigger t before insert on app_migrations for each row execute function f();"],
    ["adds a rule", "create rule r as on update to app_migrations do also select 1;"],
    ["hides rows", "alter table app_migrations enable row level security;"],
    ["changes a type", "alter table app_migrations alter name type varchar(99);"],
  ])("a file that %s is refused", async (_, text) => {
    expect(await rejected(run(["create table a (id int);", text]))).toMatchObject({ code: "history" });
    await nothing();
  });

  test("the caller chooses the rules", async () => {
    const list = files("create table a (id int);", "alter table a drop column id;");
    expect(await rejected(runMigrations(client, list, { app: "web", rules: ["drop"] }))).toMatchObject({ code: "refused", file: "0002_f.sql", findings: [{ rule: "drop", line: 1 }] });
    expect(await rejected(run(["create extension pgcrypto;"]))).toMatchObject({ code: "refused", findings: [{ rule: "extension" }] });
    expect((await runMigrations(client, list, { app: "web", rules: [] })).ran).toHaveLength(2);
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
});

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
