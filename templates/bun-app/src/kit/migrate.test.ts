import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type Database } from "./db.ts";
import { migrate } from "./migrate.ts";
import { checkMigrations, readMigrations } from "./migrations.ts";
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

// What `lint.ts` cannot see, Postgres and the check after each file still refuse.
const hidden = (sql: string) => `do $$ begin create table x1 (id int); execute $x$${sql} $x$; end $$;`;

test.each(["commit;", "end;", "create table x1 (id int); commit;", "/* */ rollback;", "abort; begin;", "savepoint a", "do $y$ begin commit; end $y$", hidden("commit")])(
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
  "refused at the start, too: %s",
  async (text) => {
    await write("0001_a.sql", `-- a file\n${text}`);
    await expect(run()).rejects.toThrow("migrations/0001_a.sql:2: ");
  },
);

// A file that ran once cannot be corrected, and a new database needs it.
test("a rule that is younger than a file does not keep it from running", async () => {
  await write("0001_a.sql", "create table a (id int);");
  await write("0002_b.sql", "set local search_path = pg_catalog; reset search_path; alter table a rename id to key;");
  await write("0003_c.sql", "-- no security definer here, no create extension\nset local lock_timeout = '2s';");
  const { findings } = await checkMigrations(dir);
  expect(findings.map(({ file, rule }) => `${file} ${rule}`)).toEqual(["0002_b.sql role-or-path", "0002_b.sql role-or-path", "0002_b.sql rename"]);
  expect(await run()).toEqual(["0001_a.sql", "0002_b.sql", "0003_c.sql"]);
});

test("a stray .SQL file fails the check and stops no app", async () => {
  await write("0001_a.sql", "create table a (id int);");
  await write("backup.SQL", "nonsense");
  expect((await checkMigrations(dir)).findings).toMatchObject([{ file: "backup.SQL", rule: "file-name", what: "never runs, because its name does not end in .sql" }]);
  expect(await run()).toEqual(["0001_a.sql"]);
});

test("the checksum is the SHA-256 of the text with \\n at the line ends", async () => {
  await write("0001_a.sql", "select 1;\r\n");
  // The databases hold these, so what is hashed must stay as it is.
  expect((await readMigrations(dir)).files).toEqual([{ name: "0001_a.sql", text: "select 1;\n", checksum: "4a45092ccf992ea92250053a80b931b787924ba61648f420555511b84f10ab6c" }]);
});

test.each([
  [["0001_a.sql", "0002_b.sql", "README.md"], []],
  [["0002_a.sql", "0003_b.sql"], ["0002_a.sql: expected number 0001"]],
  [["0001_a.sql", "0003_b.sql", "0004_c.sql"], ["0003_b.sql: expected number 0002"]],
  [["0001_a.sql", "0001_b.sql", "0002_c.sql"], ["0001_b.sql: expected number 0002"]],
  [["0001_a.sql", "0002-b.sql", "0003_C.sql", "0004_d.SQL"], ["0004_d.SQL: never runs, because its name does not end in .sql", "0002-b.sql: expected number 0002", "0003_C.sql: expected number 0003"]],
  [["1_a.sql", "a.sql"], ["1_a.sql: expected number 0001", "a.sql: expected number 0002"]],
])("names and order: %p", async (names, expected) => {
  for (const name of names) await write(name, "select 1;");
  expect((await checkMigrations(dir)).findings.map(({ file, what }) => `${file}: ${what}`)).toEqual(expected);
});

test("`migrate check` needs no database, names file and line, and fails", async () => {
  const check = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, new URL("migrate.ts", import.meta.url).pathname, ...args], { env: {}, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, text: out + err };
  };
  await write("0001_a.sql", "create table a (id int);");
  expect(await check("check", dir)).toEqual({ code: 0, text: "migrations: 1 checked, ok\n" });
  await write("0002_b.sql", "select 1;\nalter table a drop column id;\ncommit;");
  const { code, text } = await check("check", dir);
  expect(code).toBe(1);
  expect(text).toMatch(/^migrations\/0002_b\.sql:2: drop: DROP COLUMN\. .*-- contract: <reason>.*\nmigrations\/0002_b\.sql:3: transaction-control: COMMIT\. .*\n$/);
  expect(await check("chekc")).toMatchObject({ code: 1, text: expect.stringContaining("unknown command chekc") });
});

test.each(["set search_path = ''; create table public.x (id int);", "set role web;", hidden("select set_config('search_path', 'other', false)")])(
  "a file that leaves another role or search_path behind is named: %s",
  async (text) => {
    await postgres.pglite.exec("create role web");
    await write("0001_a.sql", "create table a (id int);");
    await write("0002_b.sql", text);
    await expect(run()).rejects.toThrow("0002_b.sql failed, nothing was changed: it leaves");
    expect((await postgres.pglite.query("select to_regclass('public.a') as a")).rows).toEqual([{ a: null }]);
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
