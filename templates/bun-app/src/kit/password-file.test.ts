import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { promises as fs } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { type AddressInfo, connect as dial, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type Database, DatabaseUnavailable, PAUSE_MAX_S, pause } from "./db.ts";
import { passwordFile } from "./password-file.ts";
import { START_MS, startPostgres, type TestPostgres } from "./testing.ts";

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
      expect(error.message).toContain(`DATABASE_PASSWORD_FILE: the file ${why}`);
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
    await expect(passwordFile(dir).password()).rejects.toThrow("DATABASE_PASSWORD_FILE: the file cannot be read (E");
  }, 20_000);

  test("gives the other password after a refusal, and `current` again after a change", async () => {
    const source = passwordFile(file);
    await Bun.write(file, "one\ntwo");
    expect(await Promise.all([source.password(), source.password()])).toEqual(["one", "one"]);
    // However many hear of it, it is one change.
    expect(await Promise.all([source.refused(), source.refused()])).toEqual([true, true]);
    expect(await source.password()).toBe("two");
    expect(await source.password()).toBe("two");
    await source.refused();
    expect(await source.password()).toBe("one");
    await source.refused();
    await Bun.write(file, "two\nthree");
    expect(await source.password()).toBe("two");
  });

  test("for a pool of its own turns alone, and tells the others only what worked", async () => {
    const source = passwordFile(file);
    await Bun.write(file, "one\ntwo");
    const [early, late] = [source.own(), source.own()];
    expect([await early.password(), await late.password()]).toEqual(["one", "one"]);
    await early.refused();
    expect(await early.password()).toBe("two");
    expect(await source.password()).toBe("one");
    early.worked();
    // This refusal is of a sign-in from before.
    await late.refused();
    expect([await source.password(), await source.own().password()]).toEqual(["two", "two"]);
  });

  test("has nothing else to try with one line, or two that are equal", async () => {
    for (const content of ["one", "one\none\n"]) {
      const source = passwordFile(file);
      await Bun.write(file, content);
      await source.password();
      expect(await source.refused()).toBe(false);
      expect(await source.password()).toBe("one");
    }
  });
});

test("app.toml names the form that this reader reads", async () => {
  const app = Bun.TOML.parse(await Bun.file(`${import.meta.dir}/../../app.toml`).text()) as { postgres?: { password_file?: unknown } };
  // The platform goes by this number. A reader of another form takes another one, and this test with it.
  expect(app.postgres?.password_file).toBe(2);
  // Form 2: a file that is cut short for a moment does not count,
  await Bun.write(file, "on");
  const source = passwordFile(file);
  const first = source.password();
  await Bun.sleep(30);
  await Bun.write(file, "one\ntwo\n");
  expect(await first).toBe("one");
  // line 2 is the next password, for once the server refused line 1,
  expect(await source.refused()).toBe(true);
  expect(await source.password()).toBe("two");
  // and a new file is read without a restart.
  await Bun.write(file, "two\nthree\n");
  expect(await source.password()).toBe("two");
  expect(await source.refused()).toBe(true);
  expect(await source.password()).toBe("three");
});

describe("after a refusal the file", () => {
  /** Counts the reads, each of which takes `ms` longer. */
  const reads = (ms: number) => {
    const real = fs.open.bind(fs);
    return spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      await Bun.sleep(ms);
      return real(...args);
    });
  };

  test("is read once for all refusals that come together", async () => {
    await Bun.write(file, "one\ntwo");
    const source = passwordFile(file);
    await source.password();
    const spy = reads(1);
    try {
      const answers = await Promise.all(Array.from({ length: 1_000 }, () => source.refused()));
      expect(answers.every(Boolean)).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
      // The next one looks again.
      await source.refused();
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  test("is not waited for longer than 250 ms, nor than the query may take", async () => {
    await Bun.write(file, "one\ntwo");
    for (const [limit, atMost] of [
      [undefined, 700],
      [5_000, 700],
      [20, 200],
    ] as const) {
      const source = passwordFile(file);
      await source.password();
      const spy = reads(1_500);
      try {
        const from = performance.now();
        // What it held before is what there is to try.
        expect(await source.refused(limit)).toBe(true);
        expect(performance.now() - from).toBeLessThan(atMost);
      } finally {
        spy.mockRestore();
      }
      expect(await source.password()).toBe("two");
    }
  });

  test("has nothing to try when no password was asked for", async () => {
    await Bun.write(file, "one\ntwo");
    const source = passwordFile(file);
    expect(await source.refused()).toBe(false);
    expect(await source.password()).toBe("one");
  });
});

describe("signing in", () => {
  let postgres: TestPostgres;
  let db: Database;
  let refusal: Buffer;
  beforeAll(async () => {
    postgres = await startPostgres();
    ({ refusal } = postgres);
  }, START_MS);
  afterAll(() => postgres.close());
  beforeEach(() => {
    Object.assign(postgres, { password: undefined, refusal, refusalMs: 0, acceptMs: undefined, before: undefined, refused: 0 });
    db = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: file });
  });
  afterEach(() => db.close());
  /** The client has read that its connections were cut: a later one has come and gone. A sleep can end before that on a busy machine. */
  const heard = () =>
    new Promise<void>((resolve, reject) => {
      const socket = dial({ host: "127.0.0.1", port: postgres.port });
      socket.once("error", reject);
      socket.once("close", () => resolve());
      socket.once("connect", () => socket.destroy());
    });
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
    // The values whole: a path in the stack may well hold "-secret".
    for (const password of ["one-secret", "two-secret"]) expect(Bun.inspect(error)).not.toContain(password);
    expect(postgres.refused).toBeWithin(2, 10);
    const end = Date.now() + 500;
    let asked = 0;
    const answers: Promise<unknown>[] = [];
    while (Date.now() < end) {
      answers.push(...Array.from({ length: 10 }, () => db.sql`select 1`));
      asked += 10;
      await Bun.sleep(10);
    }
    for (const { status } of await Promise.allSettled(answers)) expect(status).toBe("rejected");
    expect(asked).toBeGreaterThan(50);
    // The client waits longer after each refusal.
    expect(postgres.refused).toBeLessThan(12);
    // Either line works again: were it the one tried second, the client's pause would come twice.
    postgres.password = ["one-secret", "two-secret"];
    const { refused } = postgres;
    // The app is back after what is left of one pause, however many refusals there were. Twice its longest: the other half is for a busy machine.
    await db.ready(2 * PAUSE_MAX_S * 1000);
    expect(postgres.refused).toBe(refused);
  }, 20_000);

  test("the pause after a refusal: one for a pool that failed as a whole, then longer, and never more than 5 s", () => {
    expect(PAUSE_MAX_S).toBe(5);
    for (const size of [1, 5]) {
      const [shortest, longest] = [pause(size, () => 0), pause(size, () => 1)];
      const whole = Array.from({ length: size }, (_, at) => at + 1);
      for (const failures of whole) expect([shortest(failures), longest(failures)]).toEqual([0.015, 0.03]);
      const later = Array.from({ length: 40 }, (_, more) => longest(size + more));
      expect(later.slice(0, 6)).toEqual([0.03, 0.09, 0.27, 0.81, 2.43, PAUSE_MAX_S]);
      for (const [at, seconds] of later.entries()) {
        expect(seconds).toBeLessThanOrEqual(PAUSE_MAX_S);
        expect(shortest(size + at)).toBe(seconds / 2);
        if (at > 0) expect(seconds).toBeGreaterThanOrEqual(later[at - 1] as number);
      }
      expect(pause(size)(size + 40)).toBeWithin(PAUSE_MAX_S / 2, PAUSE_MAX_S + 1e-9);
    }
  });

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
    // And back, with the same file.
    postgres.password = "one";
    postgres.cut();
    await heard();
    const answers = await Promise.allSettled(Array.from({ length: 40 }, () => db.sql`select 1`));
    expect(answers.filter(({ status }) => status === "rejected")).toEqual([]);
  }, 20_000);

  /** The first sign-in is fast, so it serves all queries, and the others open connections that nobody uses. */
  const firstIsFast = () => {
    let signIns = 0;
    return () => (signIns++ === 0 ? 0 : 30);
  };

  test.each([
    ["used", undefined],
    ["never used", firstIsFast],
  ])("a change beside a second connection that was %s refuses no query", async (_, accept) => {
    await Bun.write(file, "one\ntwo");
    for (let round = 0; round < 3; round += 1) {
      Object.assign(postgres, { password: "one", refusalMs: 50, acceptMs: accept?.() });
      const app = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: file });
      await Promise.all([app.sql`select 1`, app.sql`select 1`]);
      await Bun.sleep(80);
      Object.assign(postgres, { password: "two", acceptMs: undefined, before: () => Bun.sleep(2) });
      const answers = Array.from({ length: 20 }, () => app.sql`select 1`);
      for (let more = 0; more < 80; more += 1) {
        await Bun.sleep(5);
        answers.push(app.sql`select 1`);
      }
      const failed = (await Promise.allSettled(answers)).filter(({ status }) => status === "rejected");
      expect(failed).toEqual([]);
      postgres.before = undefined;
      await app.close();
    }
  }, 20_000);

  test("transactions with a pool of their own that overlap, and slow refusals: none is refused", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "one";
    await works();
    Object.assign(postgres, { password: "two", refusalMs: 50, acceptMs: () => 5 });
    const answers: Promise<unknown>[] = [];
    for (let started = 0; started < 60; started += 1) {
      answers.push(db.transaction(({ sql }) => sql`select 1`, { limitMs: 5_000 }));
      await Bun.sleep(20);
    }
    const failed = (await Promise.allSettled(answers)).filter(({ status }) => status === "rejected");
    expect(failed).toEqual([]);
    // Those that began before the first one had found the other password.
    expect(postgres.refused).toBeLessThanOrEqual(15);
    // The pool for all has heard of it.
    postgres.refused = 0;
    postgres.cut();
    await db.ready(2_000);
    expect(postgres.refused).toBe(0);
  }, 20_000);

  test("refusals of one pool that overlap come to an end, and no query fails", async () => {
    await Bun.write(file, "one\ntwo");
    for (const [low, high] of [
      [20, 20],
      [0, 100],
      [20, 300],
    ] as const) {
      Object.assign(postgres, { password: "one", refusalMs: () => low + Math.random() * (high - low), refused: 0 });
      const app = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: file });
      await app.sql`select 1`;
      postgres.password = "two";
      const answers: Promise<unknown>[] = [];
      for (let burst = 0; burst < 8; burst += 1) {
        answers.push(...Array.from({ length: 20 }, () => app.sql`select 1`));
        await Bun.sleep(100);
      }
      const failed = (await Promise.allSettled(answers)).filter(({ status }) => status === "rejected");
      expect(failed).toEqual([]);
      // One for each connection, and each that came late can turn the others back once.
      expect(postgres.refused).toBeLessThanOrEqual(10);
      await app.close();
    }
  }, 20_000);

  test("none valid: a transaction with a pool of its own tries each password once, and `ready` ends in its time", async () => {
    postgres.password = "three";
    for (const [content, tries] of [
      ["one", 1],
      ["one\ntwo", 2],
    ] as const) {
      await Bun.write(file, content);
      postgres.refused = 0;
      await expect(db.transaction(({ sql }) => sql`select 1`, { limitMs: 5_000 })).rejects.toThrow("password authentication failed");
      expect(postgres.refused).toBe(tries);
    }
    const from = performance.now();
    await expect(db.ready(300)).rejects.toThrow("password authentication failed");
    // It went on for 1 s before.
    expect(performance.now() - from).toBeLessThan(800);
  }, 10_000);

  // The query gave line 1 of the file as it was, and hears of the refusal only after another sign-in has read the new one.
  test.each([
    ["one", "one\ntwo"],
    ["one\ntwo", "two"],
  ])("a file that changes from %j to %j during a refusal: the query goes on with the new one", async (before, after) => {
    for (const other of ["a pool of its own", "the same pool"]) {
      await Bun.write(file, before);
      Object.assign(postgres, { password: "two", refusalMs: 150 });
      const app = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: file });
      const early = app.sql`select 1 as a`;
      await Bun.sleep(50);
      await Bun.write(file, after);
      const late = other === "the same pool" ? app.sql`select 1 as a` : app.transaction(({ sql }) => sql`select 1 as a`, { limitMs: 5_000 });
      expect(await Promise.all([early, late])).toEqual([[{ a: 1 }], [{ a: 1 }]]);
      await app.close();
    }
  });

  test("connections that closed unused before the file changed refuse no query after it", async () => {
    await Bun.write(file, "one");
    postgres.password = "one";
    postgres.acceptMs = firstIsFast();
    await Promise.all(Array.from({ length: 5 }, () => db.sql`select 1`));
    await Bun.sleep(80);
    postgres.cut();
    await heard();
    await Bun.write(file, "one\ntwo");
    await works();
    postgres.password = "two";
    postgres.cut();
    await heard();
    for (let query = 0; query < 5; query += 1) await works();
  });

  // What a change can meet, in any order: connections that are open, new ones
  // that nobody used yet or that were lost before, slow refusals, slow
  // sign-ins, a file that changes before or after the server. As long as one
  // of the file's passwords is right, no query may fail.
  // SEED=<n> ROUNDS=<n> bun test src/kit/password-file.test.ts
  test("a change in any order refuses no query", async () => {
    const seed = Number(process.env["SEED"] ?? 3);
    let state = seed;
    const random = (below: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((state / 2_147_483_648) * below);
    };
    const some = <T>(...of: T[]) => of[random(of.length)] as T;
    /** Whole or not at all, as Kubernetes does it. */
    const write = async (content: string) => {
      await Bun.write(`${file}.new`, content);
      await rename(`${file}.new`, file);
    };
    let now = 0;
    const both = () => write(`p${now}\np${now + 1}`);
    postgres.password = "p0";
    await both();
    const steps: string[] = [];
    for (let round = 0; round < Number(process.env["ROUNDS"] ?? 60); round += 1) {
      postgres.refusalMs = some(0, 0, 5, 40);
      const signIn = some("fast", "slow", "first fast", "first fast");
      postgres.acceptMs = signIn === "fast" ? undefined : signIn === "slow" ? () => 40 : firstIsFast();
      const queries = some(1, 1, 3, 5, 20, 60);
      const own = some(0, 0, 1, 5);
      const step = some("nothing", "server", "server", "server and file", "file late", "unused lost", "all lost", "back");
      const before = random(3) === 0 ? 0 : random(30);
      steps.push(`${round}: ${queries} queries, ${own} own pools, ${step} after ${before} ms, refusal ${postgres.refusalMs}, sign-in ${signIn}`);
      // An own pool tries each password once. Were its first the wrong one, and the server changed to it just then, both would be refused.
      if (own > 0) await db.transaction(({ sql }) => sql`select 1`, { limitMs: 5_000 });
      if (step === "all lost") postgres.cut();
      if (step === "unused lost") postgres.cut("unused");
      if (step.endsWith("lost")) await heard();
      postgres.refused = 0;
      const answers = Promise.allSettled([
        ...Array.from({ length: queries }, () => db.sql`select 1`),
        ...Array.from({ length: own }, () => db.transaction(({ sql }) => sql`select 1`, { limitMs: 5_000 })),
      ]);
      if (before > 0) await Bun.sleep(before);
      if (step.startsWith("server")) postgres.password = `p${now + 1}`;
      if (step === "back") postgres.password = `p${now}`;
      if (step === "file late" || step === "server and file") {
        postgres.password = `p${now + 1}`;
        now += 1;
        if (step === "file late") await answers;
        await both();
      }
      const failed = (await answers).filter(({ status }) => status === "rejected");
      const story = `seed ${seed}\n${steps.slice(-6).join("\n")}`;
      expect(failed, story).toEqual([]);
      // Every connection of the pool, a few of those that came after, and one for each own pool.
      expect(postgres.refused, story).toBeLessThanOrEqual(12 + own);
    }
  }, 60_000);

  test("a refusal that took half of the time limit is not tried again", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "two";
    postgres.refusalMs = 1_100;
    const app = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: file }, { queryMs: 2_000 });
    await expect(app.sql`select 1`).rejects.toThrow("password authentication failed");
    expect(postgres.refused).toBe(1);
    await app.close();
  }, 10_000);

  test("the second try has only what is left of the time limit, and a sign-in that works after it runs nothing", async () => {
    await Bun.write(file, "one\ntwo");
    postgres.password = "two";
    await db.sql`create table late (a int)`;
    // Refused after 1 s, and signed in 3.7 s after the start: past the limit, but not past a second whole one.
    Object.assign(postgres, { refusalMs: 1_000, acceptMs: () => 2_700 });
    for (const own of [false, true]) {
      const app = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: file }, { queryMs: 3_000 });
      const from = performance.now();
      const answer = own ? app.transaction(({ sql }) => sql`insert into late values (1)`, { limitMs: 3_000 }) : app.sql`insert into late values (1)`;
      await expect(answer).rejects.toThrow("password authentication failed");
      expect(performance.now() - from).toBeWithin(2_900, 3_500);
      await Bun.sleep(1_000);
      await app.close();
    }
    expect(await db.sql`select a from late`).toEqual([]);
    await db.sql`drop table late`;
  }, 20_000);

  test("the file is not named in any message: its path may be the password, put there by mistake", async () => {
    postgres.password = "one";
    for (const wrong of ["hunter2", "hunter2/again", "hunter2".repeat(100)]) {
      const app = connect({ DATABASE_URL: postgres.url, DATABASE_PASSWORD_FILE: wrong });
      const error = (await app.sql`select 1`.catch((e: unknown) => e)) as Error;
      await app.close();
      expect(error.message).toContain("DATABASE_PASSWORD_FILE: the file cannot be read (E");
      expect([error.stack, Bun.inspect(error), Bun.inspect(error.cause), JSON.stringify(error)].join()).not.toContain("hunter2");
    }
    // Long: each missing file is waited for.
  }, 30_000);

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
  }, 20_000);

  test("refused before the server asked for a password, as by pg_hba.conf: once, and not tried again", async () => {
    await Bun.write(file, "one");
    let signIns = 0;
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", () => {
        signIns += 1;
        socket.end(refusal);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const app = connect({ DATABASE_URL: `postgres://app@127.0.0.1:${(server.address() as AddressInfo).port}/app`, DATABASE_PASSWORD_FILE: file });
    await expect(app.sql`select 1`).rejects.toThrow(DatabaseUnavailable);
    expect(signIns).toBe(1);
    await app.close();
    server.close();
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
  }, 20_000);
});
