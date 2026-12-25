import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type Database, DatabaseUnavailable } from "./db.ts";
import { type PasswordFile, passwordFile } from "./password-file.ts";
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

  /** Signs in as the client does, with the password it gets; `pause` hears of one that failed. */
  const signIns = async (source: PasswordFile, count: number) => Promise.all(Array.from({ length: count }, () => source.password()));
  const fail = (source: PasswordFile, count: number) => Array.from({ length: count }, (_, i) => source.pause(i + 1));

  test("gives the other password once for all that were refused together, and `current` again after a change", async () => {
    const source = passwordFile(file);
    await Bun.write(file, "one\ntwo");
    const { turn } = source;
    expect(await signIns(source, 2)).toEqual(["one", "one"]);
    fail(source, 2);
    expect([source.refused(turn), source.refused(turn)]).toEqual([true, true]);
    // An old refusal told again, with no sign-in since.
    source.refused(source.turn);
    expect(await source.password()).toBe("two");
    fail(source, 1);
    // One of the first two, late, as another pool can tell it.
    source.refused(turn);
    expect(await source.password()).toBe("two");
    source.refused(source.turn);
    expect(await source.password()).toBe("one");
    await Bun.write(file, "two\nthree");
    expect(await source.password()).toBe("two");
  });

  test("does not take a late refusal of the password before a change for one of the new `current`", async () => {
    const source = passwordFile(file);
    await Bun.write(file, "one\ntwo");
    await source.password();
    await Bun.write(file, "two\nthree");
    await source.password();
    source.connected({});
    fail(source, 1);
    expect(source.refused(source.turn)).toBe(true);
    expect(await source.password()).toBe("two");
    fail(source, 1);
    source.refused(source.turn);
    expect(await source.password()).toBe("three");
  });

  test("does not change it when the server refuses before it asks for one", async () => {
    const source = passwordFile(file);
    await Bun.write(file, "one\ntwo");
    await source.password();
    source.connected({});
    fail(source, 1);
    source.refused(source.turn);
    expect(await source.password()).toBe("one");
  });

  test("lets the client go on at once after the first sign-ins that failed together, then never again without a pause", async () => {
    const source = passwordFile(file);
    await Bun.write(file, "one\ntwo");
    for (const round of ["at first", "after a new connection worked"]) {
      await signIns(source, 2);
      expect([round, ...fail(source, 2)]).toEqual([round, 0, 0]);
      expect(source.pause(3)).toBeWithin(0.13, 0.28);
      // The same password again, because it was not the password.
      await source.password();
      expect(source.pause(4)).toBeWithin(0.4, 0.82);
      source.refused(source.turn);
      await source.password();
      expect(source.pause(20)).toBeWithin(10, 20.001);
      await source.password();
      source.connected({});
    }
    // Both tried, though one of the first two is still under way.
    await signIns(source, 2);
    fail(source, 1);
    source.refused(source.turn);
    await source.password();
    expect(source.pause(2)).toBeGreaterThan(0);
    // A file that changed is a new start too; one password alone has none.
    await Bun.write(file, "three\nfour");
    await source.password();
    // The one from before the change, then this one.
    expect([source.pause(5), source.pause(6)]).toEqual([0, 0]);
    await Bun.write(file, "one");
    await source.password();
    expect(source.pause(3)).toBeGreaterThan(0);
  });

  test("tells a new connection from one that has been open", async () => {
    const source = passwordFile(file);
    await Bun.write(file, "one\ntwo");
    const open = {};
    await source.password();
    source.connected(open);
    await signIns(source, 4);
    const pauses = [1, 2, 3, 4].map((failures) => {
      source.connected(open);
      return source.pause(failures);
    });
    expect(pauses).toEqual([0, 0, 0, 0]);
  });

  test("has nothing else to try with one line, or two that are equal", async () => {
    for (const content of ["one", "one\none\n"]) {
      const source = passwordFile(file);
      await Bun.write(file, content);
      await source.password();
      fail(source, 1);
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
    Object.assign(postgres, { password: undefined, refusal, refusalMs: 0, refused: 0 });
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

  test("many at once beside a connection that is open and busy: none is refused an answer", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "one";
    await works();
    postgres.password = "two";
    postgres.refusalMs = 50;
    for (let round = 0; round < 3; round += 1) {
      const answers = await Promise.allSettled(Array.from({ length: 200 }, () => db.sql`select 1`));
      expect(answers.filter(({ status }) => status === "rejected")).toEqual([]);
    }
    expect(postgres.refused).toBeWithin(1, 5);
    // And back, with the same file: what worked since is a new start.
    postgres.password = "one";
    postgres.cut();
    await Bun.sleep(50);
    const answers = await Promise.allSettled(Array.from({ length: 40 }, () => db.sql`select 1`));
    expect(answers.filter(({ status }) => status === "rejected")).toEqual([]);
  }, 20_000);

  test("a refusal that took half of the time limit is not tried again", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "two";
    postgres.refusalMs = 1_100;
    const app = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: file }, { queryMs: 2_000 });
    await expect(app.sql`select 1`).rejects.toThrow("password authentication failed");
    expect(postgres.refused).toBe(1);
    await app.close();
  }, 10_000);

  test("the file wins over a password in the URL, which does not stand in for it either", async () => {
    postgres.password = "one";
    const url = postgres.url.replace("app@", "app:one@");
    const app = connect({ DATABASE_URL: url, DATABASE_PASSWORD_FILE: file });
    await expect(app.sql`select 1`).rejects.toThrow("ENOENT");
    await Bun.write(file, "two");
    await expect(app.ready(300)).rejects.toThrow("password authentication failed");
    await app.close();
    const plain = connect({ DATABASE_URL: url });
    expect(await plain.sql`select 1 as a`).toEqual([{ a: 1 }]);
    await plain.close();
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
