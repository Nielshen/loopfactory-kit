import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { START_MS } from "../../../templates/bun-app/src/kit/testing.ts";
import { AT_START, contractReason, LIMITS, lint } from "./lint.ts";
import { scan, statements } from "./sql.ts";

/** What the files before have made. */
const BEFORE = `
  create table t (id int primary key, a text, b int not null default 0, "drop" text);
  create table u (id int primary key, t_id int constraint u_t references t);
  create type mood as enum ('good', 'bad');
  create type pair as (x int, y int);
  create domain small as int;
  create function f(int) returns int language sql as 'select $1';
  create view v as select id from t;
  create table k (id int);
  create table parts (id int) partition by range (id);
  create table part_1 partition of parts for values from (1) to (9);`;

/** Never allowed: rule, the line of the finding, and the file. */
const REFUSED: [rule: string, line: number, sql: string][] = [
  ["security-definer", 2, "create function g() returns int language sql\n  SECURITY /* why */ Definer as 'select 1';"],
  ["security-definer", 1, "alter function f(int) security definer;"],
  ["security-definer", 1, "create or replace procedure p() language sql security definer begin atomic select 1; select 2; end;"],
  ["security-definer", 2, "do $$ begin\n create function g() returns int language sql security definer as 'select 1'; end $$;"],
  ["concurrently", 1, "create index concurrently on t (a);"],
  ["concurrently", 1, "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS t_a ON t (a);"],
  ["concurrently", 1, "drop index concurrently t_a;"],
  ["concurrently", 1, "reindex table concurrently t;"],
  ["concurrently", 1, "reindex (concurrently) table t;"],
  ["concurrently", 1, "alter table parts detach partition part_1 concurrently;"],
  ["vacuum", 1, "vacuum analyze t;"],
  ["transaction-control", 1, "begin;"],
  ["transaction-control", 3, "create table x (id int);\n-- begin;\nCoMmIt;"],
  ["transaction-control", 1, "end;"],
  ["transaction-control", 1, "/* */ rollback;"],
  ["transaction-control", 1, "abort"],
  ["transaction-control", 1, "start transaction;"],
  ["transaction-control", 1, "savepoint a;"],
  ["transaction-control", 1, "release a;"],
  ["transaction-control", 1, "prepare transaction 'a';"],
  ["transaction-control", 1, "set transaction isolation level serializable;"],
  ["transaction-control", 1, "set session characteristics as transaction read only;"],
  ["transaction-control", 3, "do $$\nbegin\n  commit; end $$;"],
  ["transaction-control", 1, "select 'a\\'; commit; select 'b';"],
  ["transaction-control", 1, "do $$ begin commit and chain; end $$;"],
  ["transaction-control", 1, "do E'begin\\n -- it\\'s\\n commit; end';"],
  ["transaction-control", 2, "create function g() returns int begin atomic select 1 as case; end;\ncommit;"],
  ["transaction-control", 2, "create function g() returns int begin atomic select 1 as end; end;\ncommit;"],
  ["role-or-path", 1, "set role web;"],
  ["role-or-path", 1, "SET LOCAL ROLE web;"],
  ["role-or-path", 1, "reset role;"],
  ["role-or-path", 1, "set session authorization web;"],
  ["role-or-path", 1, "set session session authorization web;"],
  ["role-or-path", 1, "set search_path = other;"],
  ["role-or-path", 1, "set session search_path to other;"],
  ["role-or-path", 1, 'set "search_path" = other;'],
  ["role-or-path", 1, "set schema 'other';"],
  ["role-or-path", 1, "reset all;"],
  ["role-or-path", 1, "discard all;"],
  ["role-or-path", 1, "select pg_catalog.set_config('Search_Path', 'other', false);"],
  ["role-or-path", 1, "do $$ begin perform set_config('role', 'web', true); end $$;"],
  ["outside-schema", 1, "create schema other;"],
  ["extension", 1, "create extension if not exists pgcrypto;"],
  ["outside-schema", 1, "drop extension pgcrypto;"],
  ["outside-schema", 1, "alter system set work_mem = '1GB';"],
  ["outside-schema", 1, "create role web;"],
  ["outside-schema", 1, "create user web;"],
  ["outside-schema", 1, "alter role web set work_mem = '1GB';"],
  ["outside-schema", 1, "drop schema public cascade;"],
  ["outside-schema", 1, "create event trigger e on ddl_command_end execute function f();"],
  ["psql", 1, "\\connect other"],
  ["psql", 2, "copy t from stdin;\n\\."],
  ["unreadable", 2, "select 1;\nselect 'never ends;\ndrop table t;"],
  ["unreadable", 1, "/* /* */ drop table t;"],
  ["unreadable", 1, "do $a$ begin end $b$;"],
];

/** Allowed with a reason: rule, line, and what Postgres takes. */
const CONTRACT: [rule: string, line: number, sql: string][] = [
  ["drop", 2, "\ndrop table u;"],
  ["drop", 1, "DROP TABLE IF EXISTS u, t CASCADE;"],
  ["drop", 1, "drop view v;"],
  ["drop", 1, "alter table t drop column a;"],
  ["drop", 1, "alter table t drop a;"],
  ["drop", 1, 'alter table only public."t" drop "drop";'],
  ["drop", 2, "alter table t add column c int,\n  drop column if exists a;"],
  ["drop", 1, "alter table t alter column b drop default;"],
  ["drop", 1, "alter table u drop constraint u_t;"],
  ["drop", 1, "alter type pair drop attribute y;"],
  ["drop", 2, "alter type pair add attribute z int,\n  drop attribute y;"],
  ["drop", 1, "alter table parts detach partition part_1;"],
  ["drop", 2, "create temp table u (id int); drop table u;\ndrop table u;"],
  ["drop", 2, "do $$ begin alter table t alter column b set default case when 1 = 1 then 1 else 2 end,\n  drop column a; end $$;"],
  ["drop", 2, "do $$ begin case when true then\n  drop table u; else null; end case; end $$;"],
  ["drop", 3, "do $$ begin\n  if exists (select from t) then null; else\n    alter table t drop column a; end if; end $$;"],
  ["drop", 2, "do language 'plpgsql' '\nbegin drop table u; end';"],
  ["drop", 1, "create table if not exists u (id int); drop table u;"],
  ["drop", 2, "do $$ begin alter table t add column declare int,\n  drop column a; end $$;"],
  ["drop", 2, "do $$ begin alter table t add column begin int, add column loop int,\n  drop column a; end $$;"],
  ["drop", 3, "do $$ <<outside>> declare n int; begin <<inside>> declare m int; begin\n  for i in 1..1 loop\n  drop table u; end loop; end; end $$;"],
  ["drop", 1, "create view w as select x.begin atomic from (select 1 as begin) x; drop table u;"],
  ["drop", 2, "select \"text\"\n'a'; drop table u;"],
  ["rename", 1, "alter table t rename to t2;"],
  ["rename", 1, "alter table t * rename column a to c;"],
  ["rename", 1, "alter table if exists t rename a to c;"],
  ["rename", 1, "alter type mood rename value 'good' to 'fine';"],
  ["rename", 1, "alter function f(int) rename to g;"],
  ["rename", 1, "alter table t set schema public;"],
  ["type-change", 1, "alter table t alter column b type bigint;"],
  ["type-change", 1, "alter table t alter a set data type varchar(9) using case when a = '' then null else a end;"],
  ["type-change", 1, "alter type pair alter attribute x type bigint;"],
  ["not-null", 1, "alter table t add column c int not null;"],
  ["not-null", 1, "alter table t add if not exists c numeric(9, 2) constraint c_there not null check (c > 0);"],
  ["not-null", 1, "alter table t alter column a set not null;"],
  ["not-null", 1, "alter table t add constraint a_there not null a;"],
  ["not-null", 1, "alter domain small set not null;"],
  ["not-null", 1, "alter table t add column serial int not null;"],
  ["not-null", 1, "alter table t add generated int not null;"],
  ["not-null", 1, "alter table t add column c int not null references t (id) on delete set default;"],
  ["not-null", 1, "alter table t add column c int not null default (null);"],
  ["not-null", 1, "alter table t add column c text default ((null))::text not null;"],
  ["not-null", 1, "alter table k add primary key (id);"],
  ["not-null", 1, "alter table k add constraint k_id primary key (id);"],
];

const ALLOWED: [what: string, sql: string][] = [
  ["nothing but a comment", "-- drop table t;\n/* commit; /* drop table t; */ set role web; */"],
  ["an empty file", ""],
  ["a text", "insert into t (id, a) values (1, 'drop table t; commit; it''s; set role web;');"],
  ["a text with escapes", "insert into t (id, a) values (1, E'it\\'s; commit; \\\\');"],
  ["a text over two lines", "insert into t (id, a) values (1, E'a' -- then\n  '\\'; commit; ');"],
  ["a backslash that ends a text", "insert into t (id, a) values (1, 'c:\\');"],
  ["dollar quotes in each other", "insert into t (id, a) values (1, $a$ $$; drop table t; $$ commit; $A$ $a$);"],
  ["a name with dollars", "create table a$b$c (id int); create table d$b$ (id int);"],
  ["quoted names", 'create table "drop table t; commit" ("security definer" int, "a"" ; begin" int);'],
  ["a column called like a command", 'update t set "drop" = a; alter table t add column commit int, add column role text;'],
  ["a function's body", "create function g() returns int language plpgsql as $$\nBEGIN\n  drop table if exists tmp; -- at run time\n  return 1;\nEND;\n$$;"],
  ["a function's own search_path", "create function g() returns int language sql set search_path = '' as 'select 1';"],
  ["a function with its statements", "create function g(x int) returns int begin atomic select 1; select case x when 1 then 2 else 3 end; end; select g(1);"],
  ["security invoker", "create function g() returns int language sql security invoker as 'select 1';"],
  ["the right to run as the caller only", "create view w with (security_invoker = true) as select id from t;"],
  ["a rule with several statements", "create rule r as on delete to u do also (delete from t where false; select 1);"],
  ["a block", "do $$ declare n int; begin select count(*) into n from t; if n > 0 then raise exception 'drop table t;'; end if; end $$;"],
  ["statements without anything", ";; select 1;;; select 2;"],
  ["blocks in the text of blocks", nested(4, "null;")],
  ["a block with a loop", "do $$ begin for i in 1..10 loop insert into t (id) values (i); end loop; exception when others then raise; end $$;"],
  ["other settings", "set local lock_timeout = '2s'; select set_config('app.role', 'role', true); set constraints all deferred;"],
  ["a plain index", "create index on t (a); create unique index if not exists t_a on t (a);"],
  ["a view that is renewed", "create materialized view m as select id from t; create unique index on m (id); refresh materialized view concurrently m;"],
  ["a new column", "alter table t add column c int, add d text, add column if not exists e timestamptz not null default now();"],
  ["a new column that fills itself", "alter table t add c int not null generated always as (b + 1) stored, add n bigserial not null, add x boolean default false not null;"],
  ["the types that count up", "alter table t add c serial4 not null, add d serial8 not null, add column if not exists e serial2 not null, add f smallserial not null;"],
  ["labels called like the end of a block", "create function g() returns int begin atomic select 1 as end; select 1 as case; select x.end from (select 1 as end) x; end; select 1;"],
  ["a label called concurrently", "create view w as select a as concurrently from t; create table x as select a as concurrently from t;"],
  ["a block in a text with escapes", "do E'begin\\n null; -- it\\'s \\\\ \\n end';"],
  ["variables called like commands", "do $$ declare commit int := 1; drop int; vacuum int; begin commit := 2; drop := commit; vacuum := 3; end $$;"],
  ["defaults that are a value", "alter table t add column c int not null default (1), add d int not null default 0 references t (id) on delete set default, add e int default coalesce(null, 1) not null;"],
  ["a check that says not null", "alter table t add column c int check (c is not null or b = 0), add constraint both_there check (a is not null or b is not null);"],
  ["less strict than before", "alter table t alter column b drop not null; alter table t alter column a set default 'x';"],
  ["a new value", "alter type mood add value 'so so';"],
  ["a table of this file", "create table x (id int, y text); alter table x add z int not null, alter y type varchar(3), drop id; alter table x rename y to w; create temp table h (id int); drop table h, x;"],
  ["rights", "revoke all on t from public; comment on table t is 'drop table t';"],
];

/** `inner` in the text of `depth` blocks, each in that of the next. */
function nested(depth: number, inner: string): string {
  let sql = inner;
  for (let at = 0; at < depth; at += 1) sql = `do $a${at}$ begin\n${sql} end $a${at}$;`;
  return sql;
}

let db: PGlite;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(BEFORE);
}, START_MS);
afterAll(() => db.close());

/** As `migrate.ts` runs it, and undone afterwards. */
const run = (sql: string) =>
  db.transaction(async (tx) => {
    await tx.query("select set_config('app.migration', $1, true)", [sql]);
    await tx.exec("do $$ begin execute current_setting('app.migration'); end $$");
    await tx.rollback();
  });

test.each(REFUSED)("%s, line %i: %s", (rule, line, sql) => {
  // A reason does not help.
  expect(lint("0002_a.sql", `${sql}\n-- contract: because`)).toMatchObject([{ file: "0002_a.sql", rule, line, contract: false }]);
});

describe("needs a reason", () => {
  test.each(CONTRACT)("%s, line %i: %s", async (rule, line, sql) => {
    expect(lint("0002_a.sql", sql)).toMatchObject([{ rule, line, contract: true }]);
    expect(lint("0002_a.sql", `${sql}\n-- Contract: nothing reads it since 0001`)).toEqual([]);
    await run(sql);
  });
  test("a reason is more than the word, and stands in a comment", () => {
    expect(lint("a.sql", "-- contract:\ndrop table t;")[0]?.instead).toContain("lacks its reason");
    expect(lint("a.sql", "-- contract:\ndrop table t;\n-- contract: why")).toEqual([]);
    expect(lint("a.sql", "select '-- contract: no'; drop table t;")).toHaveLength(1);
  });
});

describe("allowed, and Postgres takes it", () => {
  test.each(ALLOWED)("%s", async (_, sql) => {
    expect(lint("0002_a.sql", sql)).toEqual([]);
    await run(sql);
  });
});

test("every finding of a file comes out, in order", () => {
  const found = lint("0002_a.sql", "alter table t drop a, rename b to c;\ncommit;\nselect 1; drop table t; create schema x;");
  expect(found.map(({ rule, line }) => [rule, line])).toEqual([["drop", 1], ["rename", 1], ["transaction-control", 2], ["drop", 3], ["outside-schema", 3]]);
});

test("what it cannot see: SQL made at run time, and what a type of the app forbids", () => {
  expect(lint("0002_a.sql", "do $$ begin execute 'drop table ' || 't'; end $$;")).toEqual([]);
  expect(lint("0002_a.sql", "alter table t add column c a_domain_that_is_not_null;")).toEqual([]);
});

test("what follows a blank, a comment, a word or a text is read, however long that is", () => {
  const long = 3_000_000;
  const extension = [{ rule: "extension" }];
  // The `E` covers the second text too, so the quote behind its backslash does not end it.
  for (const between of ["\n", "\r", " ", "\t", "\f", "\v", "--\n", " -- x\r\n"]) {
    const sql = `select E'a'\n${between.repeat(1_500_000)}'\\''; create extension x; select 1 --'`;
    expect(lint("a.sql", sql), JSON.stringify(between)).toMatchObject(extension);
  }
  const many = (text: string) => text.repeat(long / text.length);
  const before = [many(" "), many("\n"), `--${many("x")}\n`, `/*${many("/**/")}*/`, `select ${many("a")};`, `select ${many("é")};`, `select ${many("1")};`];
  before.push(`select '${many("''")}';`, `select "${many("a")}";`, `select $${many("a")}$ ' $${many("a")}$;`);
  for (const sql of before) expect(lint("a.sql", `${sql}create extension x;`), sql.slice(0, 12)).toMatchObject(extension);
  expect(contractReason(`--${many(" ")}contract: why`)).toBe("why");
});

describe("a limit for what a file costs to read", () => {
  test("DO in the text of DO", () => {
    expect(lint("a.sql", nested(4, "drop table t;"))).toMatchObject([{ rule: "drop", line: 5 }]);
    // Nobody read what is in there, so a reason does not help, and the app does not start with it.
    const deep = lint("a.sql", `drop table u;\n${nested(5, "drop table t;")}\n-- contract: why`);
    expect(deep).toMatchObject([{ rule: "too-deep", line: 6, contract: false }]);
    expect(lint("a.sql", `drop table u;\n${nested(5, "drop table t;")}`)).toMatchObject([{ rule: "drop", line: 1 }, { rule: "too-deep" }]);
    expect(deep[0]?.what).toBe("DO blocks more than 4 deep in each other, and nothing from here on was checked");
    // Beside each other they may be many.
    expect(lint("a.sql", nested(1, "null;").repeat(1_000))).toEqual([]);
  });
  test("words and signs, those in blocks too", () => {
    const half = "(".repeat(500_000);
    expect(lint("a.sql", `${half}\n${half}`)).toEqual([]);
    expect(lint("a.sql", `${half}\n${half}(`)).toHaveLength(1);
    expect(lint("a.sql", `drop table t;\n${half}\n${half}`)).toMatchObject([{ rule: "drop" }, { rule: "too-long", line: 3, contract: false }]);
    expect(lint("a.sql", `do $$ begin\n${half} end $$;\ndo $$ begin\n${half} end $$;`)).toMatchObject([{ rule: "too-long", line: 4 }]);
    // What was read half says nothing.
    expect(lint("a.sql", `${";".repeat(999_990)} alter table t add column c int not null default 0;`).map(({ rule }) => rule)).toEqual(["too-long"]);
  });
  test("both count when the app starts", () => {
    expect(AT_START).toEqual(expect.arrayContaining([...LIMITS]));
    expect(LIMITS).toEqual(["too-deep", "too-long"]);
  });
});

test("a long file is read in a moment", () => {
  const before = performance.now();
  lint("0002_a.sql", `select ${"'b' ---------------------------------------- x\n, ".repeat(2_000)} 1;`);
  lint("0002_a.sql", `select 'b'${" --".repeat(20_000)}`);
  lint("0002_a.sql", `insert into t values ${"(1, 'x', $$y$$), ".repeat(60_000)} (1);`);
  lint("0002_a.sql", nested(30_000, "null;"));
  lint("0002_a.sql", "-- contract:\nalter table t drop a;\n".repeat(30_000));
  contractReason(nested(30_000, "null;"));
  expect(performance.now() - before).toBeLessThan(2_000);
});

test("statements end where Postgres ends them", async () => {
  // Without those that hold no statement at all.
  for (const [, sql] of ALLOWED.slice(2)) {
    // PGlite answers once for each statement.
    const answers = await db.transaction(async (tx) => {
      const all = await tx.exec(sql);
      await tx.rollback();
      return all.length;
    });
    expect([sql, [...statements(scan(sql).tokens)].length]).toEqual([sql, answers]);
  }
});
