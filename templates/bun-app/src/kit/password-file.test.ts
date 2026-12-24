import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type Database, DatabaseUnavailable } from "./db.ts";
import { passwordFile } from "./password-file.ts";
import { startPostgres, type TestPostgres } from "./testing.ts";

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bun-app-password-"));
  file = join(dir, "password");
});
afterEach(() => rm(dir, { recursive: true }));

describe("the file", () => {
  const read = async (content: string | Uint8Array) => {
    await Bun.write(file, content);
    return passwordFile(file).password();
  };

  test("holds one password or two", async () => {
    for (const content of ["one", "one\n", "one\r\n", "one\ntwo", "one\ntwo\n", "one\r\ntwo\r\n"]) expect(await read(content)).toBe("one");
    expect(await read("a b=c:ü\n")).toBe("a b=c:ü");
    expect(await read("x".repeat(8 * 1024))).toHaveLength(8 * 1024);
  });

  test("is refused when it is anything else, and no message or stack says what it holds", async () => {
    const wrong: [string | Uint8Array, string][] = [
      ["", "is empty"],
      ["\n\n", "is empty"],
      ["\nhunter2\n", "must hold"],
      ["hunter2\n\nhunter2", "must hold"],
      ["hunter2\nb\nc", "must hold"],
      ["hunter2 \nb", "must hold"],
      ["hunter2\rb", "must hold"],
      ["hunter2\0b", "must hold"],
      [new Uint8Array([...Buffer.from("hunter2"), 0xff]), "is not UTF-8"],
      ["hunter2".padEnd(8 * 1024 + 1, "x"), "is larger than 8192 bytes"],
    ];
    for (const [content, why] of wrong) {
      const error = (await read(content).catch((e: unknown) => e)) as Error;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain(`${file} ${why}`);
      expect([error.message, error.stack, Bun.inspect(error.cause), JSON.stringify(error)].join()).not.toContain("hunter2");
    }
  });

  test("may be missing for a moment, not for longer", async () => {
    const source = passwordFile(file);
    const waiting = source.password();
    await Bun.sleep(30);
    await Bun.write(file, "one");
    expect(await waiting).toBe("one");
    await rm(file);
    await expect(source.password()).rejects.toThrow("cannot be read (ENOENT)");
    await expect(passwordFile(dir).password()).rejects.toThrow(`${dir} cannot be read (E`);
  });

  test("gives the other password once for all that were refused together, and `current` again after a change", async () => {
    const source = passwordFile(file);
    await Bun.write(file, "one\ntwo");
    const turn = source.turn;
    expect(await Promise.all([source.password(), source.password()])).toEqual(["one", "one"]);
    expect([source.refused(turn), source.refused(turn)]).toEqual([true, true]);
    // An old refusal told again, with no sign-in since.
    source.refused(source.turn);
    expect(await source.password()).toBe("two");
    source.refused(source.turn);
    expect(await source.password()).toBe("one");
    source.refused(source.turn);
    await Bun.write(file, "two\nthree");
    expect(await source.password()).toBe("two");
  });

  test("lets the client go on at once after the first sign-ins that failed together, then never again without a pause", async () => {
    const source = passwordFile(file);
    await Bun.write(file, "one\ntwo");
    for (const round of ["at first", "after a connection opened"]) {
      await Promise.all([source.password(), source.password()]);
      expect([round, source.pause(1), source.pause(2)]).toEqual([round, 0, 0]);
      expect(source.pause(3)).toBeWithin(0.13, 0.28);
      // The same password again, because it was not the password.
      await source.password();
      expect(source.pause(4)).toBeWithin(0.4, 0.82);
      source.refused(source.turn);
      await source.password();
      expect(source.pause(20)).toBeWithin(10, 20.001);
      source.accepted();
    }
    await Bun.write(file, "one");
    await source.password();
    expect(source.pause(3)).toBeGreaterThan(0);
  });

  test("has nothing else to try with one line, or two that are equal", async () => {
    for (const content of ["one", "one\none\n"]) {
      const source = passwordFile(file);
      await Bun.write(file, content);
      await source.password();
      expect(source.refused(source.turn)).toBe(false);
      expect(await source.password()).toBe("one");
    }
  });
});

describe("signing in", () => {
  let postgres: TestPostgres;
  let db: Database;
  let refusal: Buffer;
  beforeAll(async () => {
    postgres = await startPostgres();
    ({ refusal } = postgres);
  });
  afterAll(() => postgres.close());
  beforeEach(() => {
    Object.assign(postgres, { password: undefined, refusal, refused: 0 });
    db = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: file });
  });
  afterEach(() => db.close());
  const works = async () => expect(await db.sql`select 1 as a`).toEqual([{ a: 1 }]);

  test("a password changed between two connections needs no restart and ends none that is open", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "one";
    await works();
    // The server takes only the new one; the open connection goes on.
    const { accepted } = postgres;
    postgres.password = "two";
    await works();
    expect(postgres.accepted).toBe(accepted);
    postgres.cut();
    await db.ready(2_000);
    await works();
    expect(postgres.refused).toBe(1);
    // The file follows, with the one after it.
    await Bun.write(file, "two\nthree");
    postgres.cut();
    await db.ready(2_000);
    expect(postgres.refused).toBe(1);
  });

  test("the pooler's refusal, byte for byte as PgBouncer 1.26.2 sends it, counts too, and none of its other errors", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "two";
    for (const [length, text, works] of [
      ["\x33", "password authentication failed", true],
      ["\x2f", "SASL authentication failed", true],
      ["\x42", "no more connections allowed (max_client_conn)", false],
      ["\x75", "server login has been failing, cached error: password authentication failed (server_login_retry)", false],
    ] as const) {
      postgres.refusal = Buffer.from(`E\0\0\0${length}SFATAL\0C08P01\0M${text}\0\0`, "latin1");
      // What the length counts: all but the type.
      expect(postgres.refusal.readInt32BE(1)).toBe(postgres.refusal.length - 1);
      const app = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: file });
      const answer = await app.sql`select 1 as a`.catch((e: unknown) => e);
      if (works) expect(answer).toEqual([{ a: 1 }]);
      else expect(answer).toMatchObject({ name: "DatabaseUnavailable", message: expect.stringContaining(text) });
      await app.close();
    }
    expect(postgres.refused).toBe(4);
  });

  test("both valid: `current` is used and nothing is refused", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = ["one", "two"];
    await works();
    expect(postgres.refused).toBe(0);
  });

  test("only `next` valid: the first query already works, and no later connection tries `current`", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "two";
    await works();
    expect(postgres.refused).toBe(1);
    postgres.cut();
    await db.ready(2_000);
    // Its limit gives this one a pool of its own.
    expect(await db.transaction(({ sql }) => sql`select 2 as a`, { limitMs: 5_000 })).toEqual([{ a: 2 }]);
    expect(postgres.refused).toBe(1);
  });

  test("none valid: an error without a password, and few sign-ins however many ask", async () => {
    await Bun.write(file, "one-secret\ntwo-secret");
    postgres.password = "three";
    const error = await db.sql`select 1`.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseUnavailable);
    expect((error as Error).message).toContain("password authentication failed");
    expect(Bun.inspect(error)).not.toContain("-secret");
    expect(postgres.refused).toBe(2);
    const end = Date.now() + 500;
    let asked = 0;
    while (Date.now() < end) {
      await Promise.allSettled(Array.from({ length: 10 }, () => db.sql`select 1`));
      asked += 10;
      await Bun.sleep(1);
    }
    expect(asked).toBeGreaterThan(50);
    // The client waits longer after each refusal.
    expect(postgres.refused).toBeLessThan(12);
    postgres.password = "two-secret";
    await db.ready(5_000);
  }, 10_000);

  test("many at once: at most one refusal per connection of the pool, and none after that", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "two";
    const many = () => Promise.all(Array.from({ length: 40 }, () => db.sql`select 1`));
    await many();
    expect(postgres.refused).toBeLessThanOrEqual(5);
    postgres.refused = 0;
    postgres.cut();
    await db.ready(2_000);
    await many();
    expect(postgres.refused).toBe(0);
  });

  test("another error at the sign-in does not try `next`", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "two";
    postgres.refusal = Buffer.from(refusal.toString("latin1").replace("28P01", "57P03"), "latin1");
    await expect(db.sql`select 1`).rejects.toThrow(DatabaseUnavailable);
    expect(postgres.refused).toBe(1);
    // Had it moved on to `next`, this would be refused.
    postgres.password = "one";
    await db.ready(2_000);
    expect(postgres.refused).toBe(1);
  });

  test("a refusal inside a transaction runs it only once", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "one";
    let runs = 0;
    const run = db.transaction(async ({ sql }) => {
      runs += 1;
      await sql`do $$ begin raise exception 'no' using errcode = '28000'; end $$`;
    });
    await expect(run).rejects.toThrow(DatabaseUnavailable);
    expect(runs).toBe(1);
  });

  test("a file that is missing or wrong is the database being away, until it is right", async () => {
    postgres.password = "one";
    await expect(db.sql`select 1`).rejects.toMatchObject({ name: "DatabaseUnavailable", message: expect.stringContaining("ENOENT"), outcomeUnknown: false });
    await Bun.write(file, "a\nb\nc");
    await expect(db.ready(300)).rejects.toThrow("must hold the password in line 1");
    await Bun.write(file, "one");
    await db.ready(5_000);
    await works();
  }, 10_000);
});
