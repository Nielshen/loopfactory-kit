import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clientOptions, ConfigError, connect, type Database, DatabaseUnavailable, PAUSE_MAX_S, poolOptions, sqlState } from "./db.ts";
import { START_MS, startPostgres, type TestPostgres } from "./testing.ts";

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

  test("every pool has the short pause, with a password file or without", () => {
    const file = { password: () => Promise.resolve("one"), refused: () => Promise.resolve(false), own: () => ({ ...file, worked: () => {} }) };
    for (const [login, password] of [
      [undefined, "p"],
      [file, file.password],
    ] as const) {
      const pool = poolOptions(options("postgres://web:p@localhost/shop"), 3, 2_000, login);
      expect(pool).toMatchObject({ max: 3, queue_timeout: 2, query_timeout: 2, connect_timeout: 2, cancel_timeout: 2, password });
      const { backoff } = pool;
      if (typeof backoff !== "function") throw new Error("the pool has the client's own pause");
      // The client's own is 20 s by now, and counts each of the pool's first failures.
      for (let more = 0; more < 20; more += 1) expect(backoff(3 + 20)).toBeWithin(PAUSE_MAX_S / 2, PAUSE_MAX_S + 1e-9);
      expect(backoff(3)).toBeLessThanOrEqual(0.03);
    }
  });

  test("another host is always verified; a weaker mode is refused", () => {
    const url = "postgres://web:p%40ss@pooler.example:5433/shop";
    expect(options(url).ssl).toEqual({ rejectUnauthorized: true });
    expect(options(`${url}?sslmode=verify-full`)).toMatchObject({
      host: "pooler.example",
      port: 5433,
      user: "web",
      password: "p@ss",
      database: "shop",
      prepare: false,
    });
    expect(() => options(url, { PGSSLROOTCERT: "/none/ca.crt" })).toThrow("/none/ca.crt");
    for (const mode of ["disable", "prefer", "require", "verify-ca", "no-verify"]) {
      expect(() => options(`${url}?sslmode=${mode}`)).toThrow("sslmode=verify-full");
    }
    expect(options("postgres://app@localhost/app").ssl).toBe(false);
  });
});

test("a refused query is known in a minified bundle too, and an error of the system is none", async () => {
  const postgres = await startPostgres();
  const built = await Bun.build({
    entrypoints: ["./app.ts"],
    root: import.meta.dir,
    target: "bun",
    minify: true,
    files: {
      "./app.ts": `import { connect, sqlState } from "${import.meta.dir}/db.ts";
        export const refused = (url: string) => {
          const db = connect({ DATABASE_URL: url });
          return db.sql\`select * from nope\`.catch(sqlState).finally(() => db.close());
        };`,
    },
  });
  const dir = await mkdtemp(join(tmpdir(), "bun-app-bundle-"));
  try {
    const file = join(dir, "app.js");
    await Bun.write(file, (await built.outputs[0]?.text()) ?? "");
    const { refused } = (await import(file)) as { refused: (url: string) => Promise<unknown> };
    expect(await refused(postgres.url)).toBe("42P01");
  } finally {
    await postgres.close();
    await rm(dir, { recursive: true });
  }
  expect(sqlState(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }))).toBeUndefined();
}, START_MS);

describe("queries", () => {
  let postgres: TestPostgres;
  let db: Database;
  beforeAll(async () => {
    postgres = await startPostgres();
    db = connect({ DATABASE_URL: postgres.url });
    await postgres.pglite.exec("create table t (id int primary key, v text)");
  }, START_MS);
  afterAll(async () => {
    await db.close();
    await postgres.close();
  });

  test("every kind of value arrives as itself", async () => {
    const at = new Date("2026-01-31T12:00:00.123Z");
    const [row] = await db.sql`select ${at}::timestamptz as at, ${{ a: [1, "x"] }}::jsonb as object, ${[1, { b: 2 }]}::jsonb as list,
      ${null}::text as nothing, ${undefined}::text as missing, ${true}::boolean as yes, ${"it's"}::text as text, ${1.5}::float8 as number,
      'b' = any(${["a", 'b"c', "b"]}::text[]) as found`;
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

  test("a statement that failed fails its transaction, also when the error was caught or never awaited", async () => {
    for (const careless of [true, false]) {
      const saved = db.transaction(async ({ sql }) => {
        await sql`insert into t values (20, 'x')`;
        const again = sql`insert into t values (20, 'y')`;
        if (careless) await again.catch(() => {});
        return "saved";
      });
      expect(sqlState(await saved.catch((e: unknown) => e))).toBe("23505");
      expect(await db.sql`select * from t where id = 20`).toEqual([]);
    }
  });

  test("the server has a limit for the statement and one for the whole transaction", async () => {
    // The name `testing.ts` gives the second one.
    const [row] = await db.sql<{ statement: number; whole: number }>`
      select extract(epoch from current_setting('statement_timeout')::interval)::float8 as statement,
        extract(epoch from current_setting('transaction.timeout')::interval)::float8 as whole`;
    expect(row?.statement).toBeWithin(8, 9.001);
    expect(row?.whole).toBeWithin(9.001, 10.001);
  });

  test("an object is JSON whatever its keys", async () => {
    const odd = { serializedValues: "{x}", arrayType: "TEXT" };
    expect(await db.sql`select ${odd}::jsonb as odd`).toEqual([{ odd }]);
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
  }, START_MS);

  test("ready waits for one that starts later, and gives up with the reason", async () => {
    const first = await startPostgres();
    const { port } = first;
    await first.close();
    const db = connect({ DATABASE_URL: `postgres://app@127.0.0.1:${port}/app` });
    await expect(db.ready(300)).rejects.toThrow(DatabaseUnavailable);
    // Long, for a busy machine: nothing here measures how fast it starts.
    const waiting = db.ready(20_000);
    await Bun.sleep(300);
    const second = await startPostgres({ port });
    await waiting;
    await db.close();
    await second.close();
  }, START_MS);

  test("a silent server is an error after the limit, commits nothing, and does not use up the pool", async () => {
    const postgres = await startPostgres();
    const db = connect({ DATABASE_URL: postgres.url }, { max: 1, queryMs: 200 });
    await db.sql`create table t (id int)`;
    postgres.silent = true;
    await expect(db.sql`select 1`).rejects.toThrow("within query_timeout (0.2 seconds)");
    // The silent connection was closed, and a new one gets no answer either.
    let ran = false;
    await expect(
      db.transaction(async ({ sql }) => {
        ran = true;
        await sql`insert into t values (1)`;
      }),
    ).rejects.toThrow(DatabaseUnavailable);
    postgres.silent = false;
    await db.ready(5_000);
    expect(await db.sql`select * from t`).toEqual([]);
    expect(ran).toBe(false);
    await db.close();
    await postgres.close();
  }, START_MS);

  test("a write over its limit is not made later", async () => {
    const postgres = await startPostgres();
    const db = connect({ DATABASE_URL: postgres.url }, { queryMs: 300 });
    await db.sql`create table t (id int)`;
    // Longer than the limit and `cancel_timeout`; before that the true result would still be told.
    postgres.before = (request) => (request.includes("insert into t") ? Bun.sleep(1_000) : undefined);
    const error = await db.sql`insert into t values (1)`.catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "DatabaseUnavailable", outcomeUnknown: false });
    await Bun.sleep(1_000);
    expect((await postgres.pglite.query("select * from t")).rows).toEqual([]);
    await db.close();
    await postgres.close();
  }, START_MS);

  test("a connection lost while it commits is an unknown outcome", async () => {
    const postgres = await startPostgres();
    const db = connect({ DATABASE_URL: postgres.url });
    await db.sql`create table t (id int)`;
    for (const [at, outcomeUnknown] of [["insert into t", false], ["COMMIT", true]] as const) {
      postgres.before = (request) => {
        if (request.toUpperCase().includes(at.toUpperCase())) postgres.cut();
      };
      await expect(db.sql`insert into t values (1)`).rejects.toMatchObject({ name: "DatabaseUnavailable", outcomeUnknown });
      postgres.before = undefined;
      await db.ready(2_000);
    }
    await db.close();
    await postgres.close();
  }, START_MS);

  test("a query that finds no free connection ends after the limit", async () => {
    const postgres = await startPostgres();
    const db = connect({ DATABASE_URL: postgres.url }, { max: 1, queryMs: 300 });
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const holding = db.transaction(() => released);
    await expect(db.sql`select 1`).rejects.toMatchObject({ name: "DatabaseUnavailable", outcomeUnknown: false });
    release();
    await holding;
    expect(await db.sql`select 1 as a`).toEqual([{ a: 1 }]);
    await db.close();
    await postgres.close();
  }, START_MS);

  test("stuck connections stay few", async () => {
    const postgres = await startPostgres();
    const db = connect({ DATABASE_URL: postgres.url }, { max: 2, queryMs: 300 });
    await db.sql`select 1`;
    postgres.before = (request) => (request.includes("stuck") ? Bun.sleep(3_000) : undefined);
    for (let round = 0; round < 2; round += 1) {
      await Promise.all([1, 2, 3].map(() => db.sql`select 'stuck'`.catch(() => {})));
      await Bun.sleep(400);
      expect(postgres.open).toBeLessThanOrEqual(4);
    }
    await db.close(100);
    postgres.cut();
  }, START_MS);

  test("a stuck query does not end the others", async () => {
    const postgres = await startPostgres();
    const slow = connect({ DATABASE_URL: postgres.url }, { max: 2, queryMs: 1_000 });
    // Stuck before it begins: in PGlite's one session it would hold up the other.
    let begun = 0;
    postgres.before = (request) => {
      if (request.includes("begin") && ++begun === 1) return Bun.sleep(3_000);
      return request.includes("slow") ? Bun.sleep(800) : undefined;
    };
    const stuck = slow.sql`select 1`.catch((e: unknown) => e);
    await Bun.sleep(900);
    expect(await slow.sql`select 'slow' as a`).toEqual([{ a: "slow" }]);
    expect(await stuck).toBeInstanceOf(DatabaseUnavailable);
    await slow.close(100);
    await postgres.close();
  }, START_MS);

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
  }, START_MS);
});

// What PGlite cannot show. For a database of its own on this machine:
//   TEST_POSTGRES_URL=postgres://postgres:...@127.0.0.1:5432/postgres bun test src/kit/db.test.ts
const REAL = process.env["TEST_POSTGRES_URL"];
describe.skipIf(!REAL)("a real Postgres, 17 or later", () => {
  test("ends a transaction over its limit, whatever holds it up, and the pool goes on", async () => {
    const db = connect({ DATABASE_URL: REAL }, { max: 2, queryMs: 1_000 });
    await db.sql`drop table if exists bun_app_limits`;
    await db.sql`create table bun_app_limits (id int)`;
    const over = { name: "DatabaseUnavailable", outcomeUnknown: false };
    const many = db.transaction(async ({ sql }) => {
      await sql`insert into bun_app_limits values (1)`;
      for (let i = 0; i < 4; i += 1) await sql`select pg_sleep(0.4)`;
    });
    await expect(many).rejects.toMatchObject(over);
    const hanging = [1, 2].map(() =>
      db.transaction(async ({ sql }) => {
        await sql`insert into bun_app_limits values (2)`;
        await new Promise(() => {});
      }),
    );
    const ended = Promise.allSettled(hanging);
    // The query waits for a connection, and that wait has the same limit.
    await Bun.sleep(400);
    expect(await db.sql`select * from bun_app_limits`).toEqual([]);
    for (const result of await ended) expect(result).toMatchObject({ status: "rejected", reason: over });
    await db.sql`drop table bun_app_limits`;
    await db.close();
  }, 10_000);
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
  }, START_MS);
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

  // Both lines are there, and some of what is between them is not.
  const broken = (text: string) => text.slice(0, 100) + text.slice(200);
  test("a file without a whole certificate is an error at the start, not a turn to the public CAs", async () => {
    const ca = await Bun.file(file("ca.crt")).text();
    const trusted = ca.replaceAll(" CERTIFICATE", " TRUSTED CERTIFICATE");
    for (const text of ["", "no certificate\n", ca.slice(0, 200), broken(ca), trusted]) {
      await Bun.write(file("start.crt"), text);
      await expect(query("localhost", "start.crt")).rejects.toThrow("start.crt has no certificate, or a broken one");
    }
  });
  test("the platform's CA file verifies the server", async () => {
    expect(await query("localhost", "ca.crt")).toEqual([{ a: 1 }]);
  });
  test("the client gets the certificates of the file, however they are joined or labelled", async () => {
    const [ca, other, key] = await Promise.all(["ca.crt", "other.crt", "other.key"].map(async (name) => (await Bun.file(file(name)).text()).trim())) as [string, string, string];
    for (const [what, text] of Object.entries({
      joined: other + ca,
      "a key in front": `${key}\n${ca}`,
      "a BOM": `\uFEFF${ca}`,
      "text around": `the CA: ${ca}\nand another: ${other}\nthe end`,
      CRLF: `${other}\n${ca}\n`.replaceAll("\n", "\r\n"),
      "the old label": `${other}\n${ca}`.replaceAll(" CERTIFICATE", " X509 CERTIFICATE"),
    })) {
      await Bun.write(file("form.crt"), text);
      expect([what, await query("localhost", "form.crt")]).toEqual([what, [{ a: 1 }]]);
    }
  });
  test("another CA, another name and a missing file are refused", async () => {
    await expect(query("localhost", "other.crt")).rejects.toThrow("certificate");
    await expect(query("127.0.0.1", "ca.crt")).rejects.toThrow("does not match");
    await expect(query("localhost", "none.crt")).rejects.toThrow("none.crt");
  });
  test("a CA file that changes while the app runs counts from the next connection on", async () => {
    const [ca, other] = await Promise.all(["ca.crt", "other.crt"].map((name) => Bun.file(file(name)).text())) as [string, string];
    await Bun.write(file("bundle.crt"), other);
    const log: unknown[] = [];
    const [bad, good] = [
      { level: "error", event: "database-ca", file: file("bundle.crt"), error: "no certificate, or a broken one; the CA stays as it was last read" },
      { level: "info", event: "database-ca", file: file("bundle.crt"), outcome: "good again" },
    ];
    const db = connect({ DATABASE_URL: `postgres://app@localhost:${postgres.port}/app?sslmode=verify-full`, PGSSLROOTCERT: file("bundle.crt") }, { log: (entry) => log.push(entry) });
    // A connection of its own each time.
    const signIn = () => db.transaction(({ sql }) => sql`select 1 as a`, { limitMs: 5_000 });
    try {
      await expect(signIn()).rejects.toThrow("certificate");
      // Both, as while the server's certificate changes from one to the other.
      await Bun.write(file("bundle.crt"), other + ca);
      expect(await signIn()).toEqual([{ a: 1 }]);
      await Bun.write(file("bundle.crt"), other.trim() + ca.trim());
      expect(await signIn()).toEqual([{ a: 1 }]);
      expect(log).toEqual([]);
      // While the file is being replaced, what it held last goes on.
      for (const cut of ["", ca.slice(0, 200), other + ca.slice(0, 200), broken(ca), other + broken(ca)]) {
        await Bun.write(file("bundle.crt"), cut);
        expect([cut.length, await signIn()]).toEqual([cut.length, [{ a: 1 }]]);
      }
      await rm(file("bundle.crt"));
      expect(await signIn()).toEqual([{ a: 1 }]);
      // Bad for many connections, told once.
      expect(log).toEqual([bad]);
      await Bun.write(file("bundle.crt"), ca);
      for (let i = 0; i < 2; i += 1) expect(await signIn()).toEqual([{ a: 1 }]);
      expect(log.splice(0)).toEqual([bad, good]);
      await rm(file("bundle.crt"));
      expect(await signIn()).toEqual([{ a: 1 }]);
      expect(log.splice(0)).toEqual([{ ...bad, error: "not readable (ENOENT); the CA stays as it was last read" }]);
      // A CA that is taken out is not trusted any more, also by the pool that has worked with it.
      expect(await db.sql`select 1 as a`).toEqual([{ a: 1 }]);
      await Bun.write(file("bundle.crt"), other);
      await expect(signIn()).rejects.toThrow("certificate");
      postgres.cut();
      await Bun.sleep(100);
      await expect(db.sql`select 1`).rejects.toThrow("certificate");
      // The new one is broken at first: the database is away, and the app tries again until the file is whole.
      await Bun.write(file("bundle.crt"), broken(ca));
      await expect(signIn()).rejects.toThrow(DatabaseUnavailable);
      const ready = db.ready(10_000);
      await Bun.sleep(300);
      await Bun.write(file("bundle.crt"), ca);
      await ready;
      expect(log).toEqual([good, bad, good]);
    } finally {
      await db.close();
    }
  }, 30_000);
  test("a server without TLS is refused", async () => {
    const plain = await startPostgres();
    const db = connect({ DATABASE_URL: `${plain.url}?sslmode=verify-full`, PGSSLROOTCERT: file("ca.crt") });
    await expect(db.sql`select 1`).rejects.toThrow(DatabaseUnavailable);
    await db.close();
    await plain.close();
  }, START_MS);
});
