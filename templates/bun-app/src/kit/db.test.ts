import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clientOptions, ConfigError, connect, type Database, DatabaseUnavailable, sqlState } from "./db.ts";
import { startPostgres, type TestPostgres } from "./testing.ts";

describe("the environment", () => {
  const options = (url: string, env: Record<string, string> = {}) => clientOptions({ DATABASE_URL: url, ...env });

  test("a missing or unusable URL says what to do and never repeats the password", () => {
    expect(() => connect({})).toThrow("`postgres = true` in app.toml");
    for (const url of ["hunter2", "mysql://u:hunter2@db/app", "postgres://u:hunter2@db", "postgres://:hunter2@db/app"]) {
      let message = "";
      try {
        options(url);
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = (error as Error).message;
      }
      expect(message).toContain("DATABASE_URL");
      expect(message).not.toContain("hunter2");
    }
  });

  test("another host is always verified; a weaker mode is refused", () => {
    const url = "postgres://web:p%40ss@pooler.example:5433/shop";
    expect(options(url).tls).toEqual({ rejectUnauthorized: true });
    expect(options(`${url}?sslmode=verify-full`)).toMatchObject({
      hostname: "pooler.example",
      port: 5433,
      username: "web",
      password: "p@ss",
      database: "shop",
      prepare: false,
    });
    expect(options(url, { PGSSLROOTCERT: "/postgres/ca/ca.crt" }).tls).toMatchObject({ rejectUnauthorized: true, ca: expect.anything() });
    for (const mode of ["disable", "prefer", "require", "verify-ca", "no-verify"]) {
      expect(() => options(`${url}?sslmode=${mode}`)).toThrow("sslmode=verify-full");
    }
    expect(options("postgres://app@localhost/app").tls).toBe("disable");
  });
});

describe("queries", () => {
  let postgres: TestPostgres;
  let db: Database;
  beforeAll(async () => {
    postgres = await startPostgres();
    db = connect({ DATABASE_URL: postgres.url });
    await postgres.pglite.exec("create table t (id int primary key, v text)");
  });
  afterAll(async () => {
    await db.close();
    await postgres.close();
  });

  test("every kind of value arrives as itself", async () => {
    const at = new Date("2026-01-31T12:00:00.123Z");
    const [row] = await db.sql`select ${at}::timestamptz as at, ${{ a: [1, "x"] }}::jsonb as object, ${[1, { b: 2 }]}::jsonb as list,
      ${null}::text as nothing, ${undefined}::text as missing, ${true}::boolean as yes, ${"it's"}::text as text, ${1.5}::float8 as number,
      'b' = any(${db.sql.array(["a", 'b"c', "b"], "TEXT")}) as found`;
    expect(row).toEqual({ at, object: { a: [1, "x"] }, list: [1, { b: 2 }], nothing: null, missing: null, yes: true, text: "it's", number: 1.5, found: true });
  });

  test("text built by hand is refused", () => {
    const sql = db.sql as unknown as (text: string) => Promise<unknown>;
    expect(() => sql("select 1")).toThrow("template tag");
    expect(() => db.sql`select ${db.sql`select 1`}`).toThrow("cannot be a value");
  });

  test("a transaction is all or nothing, and its error comes out unchanged", async () => {
    const stop = new Error("stop");
    await expect(
      db.transaction(async ({ sql }) => {
        await sql`insert into t values (1, 'x')`;
        throw stop;
      }),
    ).rejects.toBe(stop);
    expect(await db.sql`select * from t`).toEqual([]);
    expect(await db.transaction(({ sql }) => sql`insert into t values (1, 'x') returning id`)).toEqual([{ id: 1 }]);
  });

  test("a refused query keeps its SQLSTATE", async () => {
    await db.sql`insert into t values (7, 'x')`;
    const error = await db.sql`insert into t values (7, 'y')`.catch((e: unknown) => e);
    expect(sqlState(error)).toBe("23505");
  });
});

describe("a database that is gone", () => {
  test("after its connections were cut, the next query works, with the renewed password", async () => {
    const postgres = await startPostgres();
    const dir = await mkdtemp(join(tmpdir(), "bun-app-"));
    const file = join(dir, "password");
    try {
      postgres.password = "one";
      await Bun.write(file, "one\n");
      const db = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: file });
      expect(await db.sql`select 1 as a`).toEqual([{ a: 1 }]);
      postgres.password = "two";
      await Bun.write(file, "two\n");
      postgres.cut();
      await db.ready(2_000);
      expect(await db.sql`select 2 as a`).toEqual([{ a: 2 }]);
      await db.close();
    } finally {
      await postgres.close();
      await rm(dir, { recursive: true });
    }
  });

  test("ready waits for one that starts later, and gives up with the reason", async () => {
    const first = await startPostgres();
    const { port } = first;
    await first.close();
    const db = connect({ DATABASE_URL: `postgres://app@127.0.0.1:${port}/app` });
    await expect(db.ready(300)).rejects.toThrow(DatabaseUnavailable);
    const waiting = db.ready(5_000);
    await Bun.sleep(300);
    const second = await startPostgres({ port });
    await waiting;
    await db.close();
    await second.close();
  });

  test("a silent server is an error after the limit, commits nothing, and does not use up the pool", async () => {
    const postgres = await startPostgres();
    const db = connect({ DATABASE_URL: postgres.url }, { max: 1, queryMs: 200 });
    await db.sql`create table t (id int)`;
    postgres.silent = true;
    await expect(db.sql`select 1`).rejects.toThrow("within 200 ms");
    // The one connection is stuck, so this waits for it, also only 200 ms.
    let ran = false;
    await expect(
      db.transaction(async ({ sql }) => {
        ran = true;
        await sql`insert into t values (1)`;
      }),
    ).rejects.toThrow("within 200 ms");
    postgres.silent = false;
    await Bun.sleep(2_200);
    expect(await db.sql`select * from t`).toEqual([]);
    expect(ran).toBe(false);
    await db.close();
    await postgres.close();
  }, 10_000);

  test("close returns although the server never answers", async () => {
    const postgres = await startPostgres();
    const db = connect({ DATABASE_URL: postgres.url }, { queryMs: 100 });
    await db.sql`select 1`;
    postgres.silent = true;
    await expect(db.sql`select 1`).rejects.toThrow(DatabaseUnavailable);
    const before = performance.now();
    await db.close(200);
    expect(performance.now() - before).toBeLessThan(1_000);
    await postgres.close();
  });
});

// Certificates are made here, so no key is in the repository. CI has openssl.
describe.skipIf(Bun.which("openssl") === null)("TLS", () => {
  let dir: string;
  let postgres: TestPostgres;
  const file = (name: string) => join(dir, name);

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "bun-app-tls-"));
    const make = async (name: string, ...more: string[]) => {
      const args = ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "2"];
      const done = Bun.spawn(["openssl", ...args, "-subj", `/CN=${name}`, "-keyout", file(`${name}.key`), "-out", file(`${name}.crt`), ...more], { stderr: "ignore" });
      expect(await done.exited).toBe(0);
    };
    await make("ca");
    await make("other");
    await make("localhost", "-CA", file("ca.crt"), "-CAkey", file("ca.key"), "-addext", "subjectAltName=DNS:localhost", "-addext", "basicConstraints=critical,CA:FALSE");
    postgres = await startPostgres({ tls: { cert: await Bun.file(file("localhost.crt")).text(), key: await Bun.file(file("localhost.key")).text() } });
  });
  afterAll(async () => {
    await postgres.close();
    await rm(dir, { recursive: true });
  });

  const query = async (host: string, ca: string) => {
    const db = connect({ DATABASE_URL: `postgres://app@${host}:${postgres.port}/app?sslmode=verify-full`, PGSSLROOTCERT: file(ca) });
    try {
      return await db.sql`select 1 as a`;
    } finally {
      await db.close();
    }
  };

  test("the platform's CA file verifies the server", async () => {
    expect(await query("localhost", "ca.crt")).toEqual([{ a: 1 }]);
  });
  test("another CA, another name and a missing file are refused", async () => {
    await expect(query("localhost", "other.crt")).rejects.toThrow("certificate");
    await expect(query("127.0.0.1", "ca.crt")).rejects.toThrow("not for this host");
    await expect(query("localhost", "none.crt")).rejects.toThrow("none.crt");
  });
  test("a server without TLS is refused", async () => {
    const plain = await startPostgres();
    const db = connect({ DATABASE_URL: `${plain.url}?sslmode=verify-full`, PGSSLROOTCERT: file("ca.crt") });
    await expect(db.sql`select 1`).rejects.toThrow(DatabaseUnavailable);
    await db.close();
    await plain.close();
  });
});
