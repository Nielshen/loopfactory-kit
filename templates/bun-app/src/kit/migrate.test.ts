import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type Database } from "./db.ts";
import { migrate } from "./migrate.ts";
import { startPostgres, type TestPostgres } from "./testing.ts";

let postgres: TestPostgres;
let db: Database;
let dir: string;
const write = (name: string, text: string) => Bun.write(join(dir, name), text);
const run = (app = "web", on = db) => migrate(on, { dir, app });
const count = async (table: string) => (await postgres.pglite.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]?.n;

beforeEach(async () => {
  postgres = await startPostgres();
  db = connect({ DATABASE_URL: postgres.url });
  dir = await mkdtemp(join(tmpdir(), "bun-app-migrations-"));
});
afterEach(async () => {
  await db.close();
  await postgres.close();
  await rm(dir, { recursive: true });
});

test("each file runs once, in order, also with several statements and a function", async () => {
  await write(
    "0001_a.sql",
    `create table a (id int);
     create function one() returns int language plpgsql as $$
     BEGIN
       return 1; -- a semicolon; in a body
     END;
     $$;
     insert into a values (one());`,
  );
  expect(await run()).toEqual(["0001_a.sql"]);
  await write("0002_b.sql", "insert into a values (2);");
  expect(await run()).toEqual(["0002_b.sql"]);
  expect(await run()).toEqual([]);
  expect(await count("a")).toBe(2);
});

test("two starts at once run a file once", async () => {
  await write("0001_a.sql", "create table a (id int); insert into a values (1);");
  const other = connect({ DATABASE_URL: postgres.url });
  const ran = await Promise.all([run(), run("web", other), run(), run("web", other)]);
  await other.close();
  expect(ran.flat()).toEqual(["0001_a.sql"]);
  expect(await count("a")).toBe(1);
});

test("a failure names its file and leaves nothing behind, not even the files before it", async () => {
  await write("0001_a.sql", "create table a (id int);");
  await write("0002_b.sql", "insert into a values (1); insert into nope values (1);");
  await expect(run()).rejects.toThrow('0002_b.sql failed, nothing was changed: relation "nope" does not exist');
  expect((await postgres.pglite.query("select to_regclass('a') as a, to_regclass('app_migrations') as m")).rows).toEqual([{ a: null, m: null }]);
});

test("changed history is refused: an edited file, one put in between, a gap, a transaction", async () => {
  await write("0001_a.sql", "create table a (id int);\n");
  await write("0002_c.sql", "create table c (id int);");
  await run();
  // Windows line ends are no edit.
  await write("0001_a.sql", "create table a (id int);\r\n");
  expect(await run()).toEqual([]);

  await write("0001_a.sql", "create table a (id bigint);");
  await expect(run()).rejects.toThrow("0001_a.sql was changed after it ran");
  await rm(join(dir, "0001_a.sql"));
  await write("0001_b.sql", "create table b (id int);");
  await expect(run()).rejects.toThrow("0001_b.sql comes before 0002_c.sql");
  await write("0004_d.sql", "select 1;");
  await expect(run()).rejects.toThrow("expected number 0003");
});

test.each(["commit;", "end;", "create table x1 (id int); commit; create table x2 (id int);", "/* */ rollback;", "abort; begin;", "do $$ begin commit; end $$;"])(
  "a file cannot leave the transaction: %s",
  async (text) => {
    await write("0001_a.sql", "create table a (id int);");
    await write("0002_b.sql", text);
    await expect(run()).rejects.toThrow("0002_b.sql failed, nothing was changed");
    const { rows } = await postgres.pglite.query("select to_regclass('a') as a, to_regclass('x1') as x, to_regclass('app_migrations') as m");
    expect(rows).toEqual([{ a: null, x: null, m: null }]);
  },
);

test.each(["create extension pgcrypto;", "create function f() returns int language sql SECURITY  DEFINER as 'select 1';", "\\connect other"])(
  "what the platform refuses is refused here too: %s",
  async (text) => {
    await write("0001_a.sql", text);
    await expect(run()).rejects.toThrow("0001_a.sql: the platform refuses");
  },
);

test.each(["set search_path = ''; create table public.x (id int);", "set role web;", "select set_config('search_path', 'other', false);"])(
  "a file that leaves another role or search_path behind is named: %s",
  async (text) => {
    await postgres.pglite.exec("create role web");
    await write("0001_a.sql", "create table a (id int);");
    await write("0002_b.sql", text);
    await expect(run()).rejects.toThrow("0002_b.sql failed, nothing was changed: it leaves");
    expect((await postgres.pglite.query("select to_regclass('public.a') as a")).rows).toEqual([{ a: null }]);
    await write("0002_b.sql", "set role web; reset role;");
    expect(await run()).toEqual(["0001_a.sql", "0002_b.sql"]);
  },
);

test("a file that Postgres does not permit is named, and not taken for a role that may not migrate", async () => {
  await postgres.pglite.exec("create table theirs (id int); create role web; grant create on schema public to web; set role web");
  await write("0001_a.sql", "alter table theirs add column more int;");
  await expect(run()).rejects.toThrow("0001_a.sql failed, nothing was changed: must be owner of table theirs");
});

test("a role that may not read the history says which right is missing", async () => {
  await write("0001_a.sql", "create table a (id int);");
  await run();
  await postgres.pglite.exec("create role web; set role web");
  await expect(run()).rejects.toThrow("grant select on app_migrations to web");
});

test("an older version of the app starts on a newer schema", async () => {
  await write("0001_a.sql", "create table a (id int);");
  await write("0002_b.sql", "create table b (id int);");
  await run();
  await rm(join(dir, "0002_b.sql"));
  expect(await run()).toEqual([]);
});

test("apps that share a database keep their own history", async () => {
  await write("0001_a.sql", "create table if not exists a (id int);");
  expect(await run("web")).toEqual(["0001_a.sql"]);
  expect(await run("jobs")).toEqual(["0001_a.sql"]);
});

test("a role that may not change the schema starts when nothing is missing, else says who must", async () => {
  await write("0001_a.sql", "create table a (id int);");
  await run();
  await postgres.pglite.exec("create role web; grant select, insert, update, delete on all tables in schema public to web; set role web");
  expect(await run()).toEqual([]);
  await write("0002_b.sql", "create table b (id int);");
  await expect(run()).rejects.toThrow(/missing \(0002_b\.sql\).*may not change the schema.*LF_APP=web bun src\/kit\/migrate\.ts/);
});
