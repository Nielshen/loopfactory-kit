import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMigrations, contractReason, migrationChecksum, orderMigrations, readMigrations } from "./index.ts";

let dir: string;
const write = (name: string, text: string | Uint8Array) => Bun.write(join(dir, name), text);
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "migrate-files-"));
});
afterEach(() => rm(dir, { recursive: true }));

test("the checksum is the SHA-256 of the text with \\n at the line ends", async () => {
  await write("0001_a.sql", "select 1;\r\n");
  // The databases hold these, so what is hashed must stay as it is.
  expect((await readMigrations(dir)).files).toEqual([{ name: "0001_a.sql", text: "select 1;\n", checksum: "4a45092ccf992ea92250053a80b931b787924ba61648f420555511b84f10ab6c" }]);
});

test.each([
  [["0001_a.sql", "0002_b.sql", ".DS_Store"], []],
  [["0001_a.sql", "README.md"], ["README.md: never runs, because its name does not end in .sql"]],
  [[`0001_${"a".repeat(100)}.sql`, `0002_${"b".repeat(101)}.sql`], [`0002_${"b".repeat(101)}.sql: the name is too long`]],
  [["0002_a.sql", "0003_b.sql"], ["0002_a.sql: expected number 0001"]],
  [["0001_a.sql", "0003_b.sql", "0004_c.sql"], ["0003_b.sql: expected number 0002"]],
  [["0001_a.sql", "0001_b.sql", "0002_c.sql"], ["0001_b.sql: expected number 0002"]],
  [["0001_a.sql", "0002-b.sql", "0003_C.sql", "0004_d.SQL"], ["0004_d.SQL: never runs, because its name does not end in .sql", "0002-b.sql: expected number 0002", "0003_C.sql: expected number 0003"]],
  [["1_a.sql", "a.sql"], ["1_a.sql: expected number 0001", "a.sql: expected number 0002"]],
])("names and order: %p", async (names, expected) => {
  for (const name of names) await write(name, "select 1;");
  expect((await checkMigrations(dir)).findings.map(({ file, what }) => `${file}: ${what}`)).toEqual(expected);
});

test("files on disk and texts from elsewhere give the same", async () => {
  await write("0002_b.sql", new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("select 'é';\r\n")]));
  await write("0001_a.sql", "select 1;");
  await write("notes.txt", "x");
  const entries = [{ name: "0002_b.sql", text: "select 'é';\n" }, { name: "notes.txt", text: "x" }, { name: "0001_a.sql", text: "select 1;" }];
  expect(await readMigrations(dir)).toEqual(orderMigrations(entries));
  expect(orderMigrations(entries).files[1]?.checksum).toBe(migrationChecksum("select 'é';\r\n"));
});

test("the reason of a contract file", () => {
  expect(contractReason("-- contract: no code reads it since release 2\ndrop table a;")).toBe("no code reads it since release 2");
  expect(contractReason("-- contract:\ndrop table a;")).toBeUndefined();
  expect(contractReason("select '-- contract: no';")).toBeUndefined();
});

test("`lf-migrate check`", async () => {
  const check = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, new URL("cli.ts", import.meta.url).pathname, ...args], { env: {}, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, text: out + err };
  };
  await write("0001_a.sql", "create table a (id int);");
  expect(await check("check", dir)).toEqual({ code: 0, text: "migrations: 1 checked, ok\n" });
  await write("0002_b.sql", "drop table a;");
  expect(await check("check", dir)).toMatchObject({ code: 1, text: expect.stringContaining("migrations/0002_b.sql:1: drop: ") });
  expect(await check("check", join(dir, "none"))).toMatchObject({ code: 1 });
  expect(await check("run")).toMatchObject({ code: 2, text: expect.stringContaining("usage: lf-migrate check") });
});
