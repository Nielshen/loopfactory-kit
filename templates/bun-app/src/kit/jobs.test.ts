import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { connect, type Database, type Sql } from "./db.ts";
import { type Job, type JobOptions, type JobRunner, type Jobs, jobStates, spreadOf, startJobs } from "./jobs.ts";
import { migrate } from "./migrate.ts";
import { startPostgres, type TestPostgres } from "./testing.ts";

interface Context {
  readonly sql: Sql;
}
type Entry = Record<string, unknown>;

let postgres: TestPostgres;
let db: Database;
let runners: JobRunner[];
let log: Entry[];
/** Of this test, from its first start on. */
let app: string | undefined;

// Long, for a busy machine: each test starts a database and waits for real runs, and none measures how fast.
setDefaultTimeout(30_000);
beforeEach(async () => {
  postgres = await startPostgres();
  db = connect({ DATABASE_URL: postgres.url });
  await migrate(db);
  runners = [];
  log = [];
  app = undefined;
});
afterEach(async () => {
  await Promise.all(runners.map((runner) => runner.stop()));
  await db.close();
  await postgres.close();
});

/**
 * An app's name with which none of these jobs has its time of the hour within
 * five minutes from now. At that time a job begins, and rightly so: a test that
 * says "not again" must not meet it.
 */
const quietApp = (names: readonly string[]): string => {
  const now = Date.now() / 1000;
  const isFar = (name: string, candidate: string) => {
    const left = (((spreadOf(candidate, name) - now) % 3600) + 3600) % 3600;
    return left > 300 && left < 3300;
  };
  for (let n = 0; ; n += 1) if (names.every((name) => isFar(name, `web-${n}`))) return `web-${n}`;
};
const start = async (jobs: Jobs<Context>, options: JobOptions = {}, on = db) => {
  app ??= quietApp(Object.keys(jobs));
  const runner = await startJobs(jobs, { sql: on.sql }, { log: (entry) => log.push(entry), app, pollMs: 20, graceMs: 100, ...options });
  runners.push(runner);
  return runner;
};
const every = (run: Job<Context>["run"], limitSeconds = 60): Job<Context> => ({ everyMinutes: 60, limitSeconds, run });
/** As if the last run had begun that long ago. */
const lastBegan = (name: string, ago = "1 day") =>
  db.sql`insert into kit_jobs (name, started_at) values (${name}, now() - ${ago}::interval) on conflict (name) do update set started_at = excluded.started_at`;
const state = async (name: string) => {
  const [found] = await jobStates(db.sql, { [name]: {} });
  if (found === undefined) throw new Error(`no row for ${name}`);
  return found;
};
const row = async (name: string) =>
  (await postgres.pglite.query<{ lease_until: Date | null; again: boolean; left: number | null }>(
    "select lease_until, again, extract(epoch from lease_until - now())::float8 as left from kit_jobs where name = $1",
    [name],
  )).rows[0];
const until = async (done: () => unknown) => {
  const end = performance.now() + 20_000;
  while (!(await done())) {
    if (performance.now() > end) throw new Error(`waited in vain; the log: ${JSON.stringify(log)}`);
    await Bun.sleep(10);
  }
};
const outcomes = (job?: string) => log.filter((entry) => entry["event"] === "job" && (job === undefined || entry["job"] === job)).map((entry) => entry["outcome"]);
/** Several rounds of the runner. */
const rounds = () => Bun.sleep(300);
/** A run that goes on until the test ends it, whatever its signal says. */
const deaf = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  let begun = 0;
  return {
    run: async () => {
      begun += 1;
      await promise;
    },
    end: resolve,
    get begun() {
      return begun;
    },
  };
};
/** Another copy of the app, as a process of its own; `start(run)` in `code` starts its one job, `pull`. `next` is its next line. */
const copyOfApp = (code: string) => {
  app ??= quietApp(["pull"]);
  const head = `import { connect } from "./db.ts";
    import { startJobs } from "./jobs.ts";
    const start = (run) => startJobs({ pull: { everyMinutes: 60, limitSeconds: 60, run } }, { sql: connect(process.env).sql }, { app: ${JSON.stringify(app)}, pollMs: 20 });`;
  const env = { ...process.env, DATABASE_URL: postgres.url };
  const child = Bun.spawn([process.execPath, "-e", head + code], { cwd: import.meta.dir, env, stdout: "pipe", stderr: "inherit" });
  const lines = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  return { child, next: async () => (await lines.read()).value?.trim() };
};
const obeys = ({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

test("a job that is due runs once with its context, and says so in the log and in its state", async () => {
  await lastBegan("pull");
  let seen = 0;
  await start({
    pull: every(async ({ sql, signal }) => {
      expect(signal.aborted).toBe(false);
      expect((await state("pull")).running).toBe(true);
      seen += (await sql<{ n: number }>`select 1 as n`)[0]?.n ?? 0;
    }),
  });
  await until(async () => (await state("pull")).succeededAt);
  await rounds();
  expect(seen).toBe(1);
  expect(log).toEqual([{ level: "info", event: "job", job: "pull", outcome: "succeeded", ms: expect.any(Number), every: 3600, sinceSuccess: 0 }]);
  const { startedAt, succeededAt, ...rest } = await state("pull");
  expect(startedAt).toBeInstanceOf(Date);
  expect(succeededAt).toBeInstanceOf(Date);
  expect(rest).toEqual({ name: "pull", running: false, failedAt: null, error: null });
});

test("each line says how often the job is to run and how long ago it last succeeded, or was new", async () => {
  await db.sql`insert into kit_jobs (name, created_at, started_at, succeeded_at) values
    ('new', now() - interval '3 days', null, null),
    ('late', now() - interval '9 days', now() - interval '1 day', now() - interval '2 days')`;
  const fail = async () => {
    await Bun.sleep(1100);
    throw new Error("no");
  };
  await start({ new: every(fail), late: { dailyHour: 0, limitSeconds: 60, run: fail } });
  await until(() => outcomes().length === 2);
  const day = 86_400;
  const line = (job: string) => log.find((entry) => entry["job"] === job) as { every: number; sinceSuccess: number };
  expect(line("new").every).toBe(3600);
  expect(line("late").every).toBe(day);
  // The time of the run counts, and that of the other before it.
  for (const [job, days] of [["new", 3], ["late", 2]] as const) {
    expect(line(job).sinceSuccess).toBeInteger();
    expect(line(job).sinceSuccess).toBeWithin(days * day + 1, days * day + 60);
  }
});

test("a run that was lost says so too, and a success begins the count anew", async () => {
  await db.sql`insert into kit_jobs (name, created_at, started_at, lease_until, run) values
    ('pull', now() - interval '3 hours', now() - interval '2 hours', now() - interval '1 hour', gen_random_uuid())`;
  await start({ pull: every(async () => {}) });
  await until(() => outcomes().length === 2);
  expect(log[0]?.["sinceSuccess"]).toBeWithin(3 * 3600, 3 * 3600 + 60);
  expect(log).toMatchObject([
    { outcome: "lost", every: 3600 },
    { outcome: "succeeded", every: 3600, sinceSuccess: 0 },
  ]);
});

test("a new job waits for its first time, and another start does not change that", async () => {
  const jobs = { pull: every(async () => {}) };
  const first = await start(jobs);
  await rounds();
  await first.stop();
  await start(jobs);
  await rounds();
  expect(log).toEqual([]);
  expect(await state("pull")).toEqual({ name: "pull", running: false, startedAt: null, succeededAt: null, failedAt: null, error: null });
  // Its first time came while nobody was there.
  await db.sql`update kit_jobs set created_at = now() - interval '61 minutes'`;
  await until(() => log.length === 1);
});

test("after days off it runs once, not once for each time missed", async () => {
  await lastBegan("pull", "10 days");
  await start({ pull: { everyMinutes: 1, limitSeconds: 10, run: async () => {} } });
  await until(async () => (await state("pull")).succeededAt);
  await rounds();
  // Two if a minute begins just now.
  expect(log.length).toBeLessThanOrEqual(2);
});

test("a failed run is noted without stopping the others, is not repeated at once, and its error stays after a success", async () => {
  await lastBegan("bad");
  await lastBegan("good", "2 hours");
  let fails = true;
  await start({
    bad: every(async () => {
      if (fails) throw new TypeError(`no\0t today ${"x".repeat(1000)}`);
    }),
    good: every(async () => {}),
  });
  await until(async () => (await state("good")).succeededAt);
  await rounds();
  expect(log.map(({ job, outcome, level }) => [job, outcome, level])).toEqual([
    ["bad", "failed", "error"],
    ["good", "succeeded", "info"],
  ]);
  expect(log[0]).toMatchObject({ event: "job", ms: expect.any(Number), error: expect.stringContaining("TypeError: no") });
  const failed = await state("bad");
  expect(failed).toMatchObject({ running: false, succeededAt: null, failedAt: expect.any(Date) });
  expect(failed.error).toStartWith("TypeError: not today xxx");
  expect(failed.error).toHaveLength(500);

  fails = false;
  await lastBegan("bad");
  await until(async () => (await state("bad")).succeededAt);
  const { succeededAt, failedAt, error } = await state("bad");
  expect(succeededAt?.getTime()).toBeGreaterThan(failedAt?.getTime() ?? 0);
  expect(error).toBe(failed.error);
});

test("whatever a job throws costs that run only", async () => {
  const itself = new Error("its own cause");
  itself.cause = itself;
  const unprintable = Object.assign(new Error(), { message: Object.create(null) as string });
  const thrown = { a: itself, b: Object.create(null) as unknown, c: unprintable, d: undefined };
  const jobs: Record<string, Job<Context>> = { last: every(async () => {}) };
  for (const [name, what] of Object.entries(thrown)) {
    await lastBegan(name, "2 days");
    jobs[name] = every(() => Promise.reject(what));
  }
  await lastBegan("last");
  await start(jobs);
  await until(async () => (await state("last")).succeededAt);
  expect(outcomes()).toEqual(["failed", "failed", "failed", "failed", "succeeded"]);
  expect((await jobStates(db.sql, thrown)).map(({ error }) => error)).toEqual([
    "Error: its own cause",
    "something without a text was thrown",
    "something without a text was thrown",
    "undefined",
  ]);
});

test("a job that throws before its first wait is a failed run too", async () => {
  await lastBegan("pull");
  await start({
    pull: every(() => {
      throw new Error("at once");
    }),
  });
  await until(async () => (await state("pull")).failedAt);
  expect((await state("pull")).error).toBe("Error: at once");
});

test("two jobs due at the same minute run one after the other, the one that waits longer first", async () => {
  await lastBegan("a", "3 hours");
  await lastBegan("b", "5 hours");
  await lastBegan("c", "4 hours");
  let now = 0;
  let most = 0;
  const order: string[] = [];
  const job = (name: string) =>
    every(async () => {
      order.push(name);
      now += 1;
      most = Math.max(most, now);
      await Bun.sleep(50);
      now -= 1;
    });
  // The next one begins without waiting for the next question.
  await start({ a: job("a"), b: job("b"), c: job("c") }, { pollMs: 60_000 });
  await until(() => log.length === 3);
  expect(order).toEqual(["b", "c", "a"]);
  expect(most).toBe(1);
});

test("of two copies of the app one runs the job, and the other does not begin it meanwhile or after", async () => {
  await lastBegan("pull");
  const long = deaf();
  const other = connect({ DATABASE_URL: postgres.url });
  try {
    await Promise.all([start({ pull: every(long.run) }), start({ pull: every(long.run) }, {}, other)]);
    await until(() => long.begun === 1);
    await rounds();
    long.end();
    await until(() => log.length === 1);
    await rounds();
    expect(long.begun).toBe(1);
    expect(outcomes()).toEqual(["succeeded"]);
  } finally {
    await Promise.all(runners.map((runner) => runner.stop()));
    await other.close();
  }
});

test("only the database's clock counts: a machine whose own is days ahead or behind begins nothing early and nothing twice", async () => {
  /** A copy of the app whose machine is `days` off: the test database has this process's clock. */
  const copy = (days: number) =>
    copyOfApp(`const now = Date.now;
      const off = () => now() + ${days} * 86_400_000;
      globalThis.Date = class extends Date { constructor(...given) { super(...(given.length > 0 ? given : [off()])); } static now = off; };
      await start(async () => { console.log("begun"); });
      console.log("ready");`);
  const copies = [copy(3), copy(-3)];
  try {
    for (const { next } of copies) expect(await next()).toBe("ready");
    const said = copies.map(({ next }) => next());
    await rounds();
    expect(await Promise.race([...said, Bun.sleep(500).then(() => "nothing")])).toBe("nothing");
    await lastBegan("pull");
    expect(await Promise.race(said)).toBe("begun");
    expect(await Promise.race([Promise.all(said), Bun.sleep(1_000).then(() => "one only")])).toBe("one only");
  } finally {
    for (const { child } of copies) child.kill("SIGKILL");
  }
  const [{ off } = { off: Number.NaN }] = await db.sql<{ off: number }>`select abs(extract(epoch from now() - started_at))::float8 as off from kit_jobs`;
  expect(off).toBeLessThan(60);
});

test("a process that dies in the middle keeps the job until its lease is over; then the next time begins, and the lost run is told", async () => {
  await lastBegan("pull");
  const { child, next } = copyOfApp(`await start(() => { console.log("begun"); return new Promise(() => {}); });`);
  expect(await next()).toBe("begun");
  child.kill("SIGKILL");
  await child.exited;
  expect((await row("pull"))?.left).toBeWithin(60, 90.01);

  await start({ pull: every(async () => {}) });
  await rounds();
  expect(log).toEqual([]);

  // Over, but the job has begun already for this time: a run that kills its process must not do so again and again.
  await db.sql`update kit_jobs set lease_until = now() - interval '1 second'`;
  await rounds();
  expect(log).toEqual([]);
  expect(await state("pull")).toMatchObject({ running: false, succeededAt: null, failedAt: expect.any(Date), error: expect.stringContaining("did not end") });

  await lastBegan("pull");
  await until(async () => (await state("pull")).succeededAt);
  expect(log.map(({ level, outcome }) => [level, outcome])).toEqual([
    ["error", "lost"],
    ["info", "succeeded"],
  ]);
  expect(await state("pull")).toMatchObject({ failedAt: expect.any(Date), error: expect.stringContaining("did not end") });
});

test("a run that kills its process is not begun again at once, also when it was itself the second try after a stop", async () => {
  await db.sql`insert into kit_jobs (name, started_at, again) values ('pull', now(), true)`;
  const { child, next } = copyOfApp(`await start(() => { console.log("begun"); return new Promise(() => {}); });`);
  expect(await next()).toBe("begun");
  child.kill("SIGKILL");
  await child.exited;
  await db.sql`update kit_jobs set lease_until = now() - interval '1 second'`;
  await start({ pull: every(async () => {}) });
  await rounds();
  expect(log).toEqual([]);
  expect((await state("pull")).error).toContain("did not end");
});

test("at the limit the signal is aborted, and the run is over the time limit", async () => {
  await lastBegan("slow");
  await start({ slow: every(obeys, 1) });
  await until(async () => (await state("slow")).failedAt);
  expect(log).toMatchObject([{ level: "error", event: "job", job: "slow", outcome: "timeout", error: "Error: over the time limit of 1 s" }]);
  expect((await row("slow"))?.lease_until).toBeNull();
});

test("a run that still succeeds when told to stop at its limit has succeeded", async () => {
  await lastBegan("slow");
  await start({ slow: every(({ signal }) => new Promise((resolve) => signal.addEventListener("abort", resolve)), 1) }, { graceMs: 5_000 });
  await until(() => log.length === 1);
  expect(outcomes()).toEqual(["succeeded"]);
});

test("a run that never ends stops its job in this copy of the app, however many times pass, and no other job", async () => {
  await lastBegan("deaf", "3 days");
  await lastBegan("other");
  const long = deaf();
  let others = 0;
  await start({
    deaf: every(long.run, 1),
    other: every(async () => {
      others += 1;
    }),
  });
  await until(() => others === 1);
  expect(log).toMatchObject([
    { job: "deaf", outcome: "timeout", level: "error", error: expect.stringContaining("did not begin the job again") },
    { job: "other", outcome: "succeeded" },
  ]);
  for (let interval = 2; interval <= 5; interval += 1) {
    await lastBegan("deaf", "3 days");
    await lastBegan("other");
    await until(() => others === interval);
    await rounds();
  }
  expect(long.begun).toBe(1);
  expect(outcomes("deaf")).toEqual(["timeout"]);
  // What a page of the app shows.
  expect(await state("deaf")).toMatchObject({ running: false, succeededAt: null, failedAt: expect.any(Date), error: expect.stringContaining("ignored its signal") });
  // It ends after all: the job is due and begins.
  long.end();
  await until(async () => (await state("deaf")).succeededAt);
  expect(long.begun).toBe(2);
});

test("another copy of the app does begin it: two at once, and the late end of the first changes nothing", async () => {
  await lastBegan("deaf");
  const first = deaf();
  const second = deaf();
  await start({ deaf: every(first.run, 1) });
  await until(() => log.length === 1);
  await lastBegan("deaf");
  await start({ deaf: every(second.run) });
  await until(() => second.begun === 1);
  // Both are on now.
  first.end();
  await rounds();
  expect(first.begun).toBe(1);
  expect(await state("deaf")).toMatchObject({ running: true, succeededAt: null });
  second.end();
  await until(async () => (await state("deaf")).succeededAt);
  expect(outcomes()).toEqual(["timeout", "succeeded"]);
});

test("the end of a run that lost its job to another copy meanwhile changes nothing", async () => {
  await lastBegan("pull");
  const long = deaf();
  await start({ pull: every(long.run) });
  await until(() => long.begun === 1);
  // As after a machine that stood still for longer than the lease.
  await db.sql`update kit_jobs set run = ${crypto.randomUUID()}`;
  long.end();
  await until(() => log.length === 1);
  await rounds();
  expect(await state("pull")).toMatchObject({ running: true, succeededAt: null });
});

test("a stop aborts the run that is on; the next start runs it again at once", async () => {
  await lastBegan("pull");
  const runner = await start({ pull: every(obeys) }, { graceMs: 20_000 });
  await until(async () => (await state("pull")).running);
  const before = performance.now();
  await runner.stop();
  expect(performance.now() - before).toBeLessThan(10_000);
  expect(log).toEqual([{ level: "info", event: "job", job: "pull", outcome: "stopped", ms: expect.any(Number), every: 3600, sinceSuccess: expect.any(Number) }]);
  expect(await row("pull")).toEqual({ lease_until: null, again: true, left: null });
  expect(await state("pull")).toMatchObject({ running: false, failedAt: null, error: null });

  await start({ pull: every(async () => {}) });
  await until(async () => (await state("pull")).succeededAt);
  await rounds();
  expect(outcomes()).toEqual(["stopped", "succeeded"]);
  expect((await row("pull"))?.again).toBe(false);
});

test("a stop during a run that ignores it ends in time, and the next copy waits until that process is surely gone", async () => {
  await lastBegan("pull");
  const long = deaf();
  const runner = await start({ pull: every(long.run) });
  await until(() => long.begun === 1);
  await runner.stop();
  expect(outcomes()).toEqual(["stopped"]);
  const left = await row("pull");
  expect(left?.again).toBe(true);
  expect(left?.left).toBeWithin(1, 30.01);

  await start({ pull: every(async () => {}) });
  await rounds();
  expect(outcomes()).toEqual(["stopped"]);
  await db.sql`update kit_jobs set lease_until = now() - interval '1 second'`;
  await until(() => log.length === 2);
  // Not lost: it was told.
  expect(outcomes()).toEqual(["stopped", "succeeded"]);
  expect((await state("pull")).error).toBeNull();
  long.end();
});

test("a stop stays a stop, also when the limit passes while the run is given time to obey", async () => {
  await lastBegan("pull");
  const long = deaf();
  const runner = await start({ pull: every(long.run, 1) }, { graceMs: 1_500 });
  await until(() => long.begun === 1);
  await runner.stop();
  expect(outcomes()).toEqual(["stopped"]);
  expect((await row("pull"))?.again).toBe(true);
  long.end();
});

test("nothing begins after a stop", async () => {
  await lastBegan("a", "2 days");
  await lastBegan("b");
  let begun = 0;
  const run = async () => {
    begun += 1;
    await Bun.sleep(100);
  };
  const runner = await start({ a: every(run), b: every(run) });
  await until(() => begun === 1);
  await runner.stop();
  expect(begun).toBe(1);
  expect(outcomes()).toEqual(["succeeded"]);
});

test("a stop while the database hands out a job begins nothing, and the next start does", async () => {
  await lastBegan("pull");
  let begun = 0;
  const run = async () => {
    begun += 1;
  };
  let stopped: Promise<void> | undefined;
  const { promise, resolve } = Promise.withResolvers<JobRunner>();
  postgres.before = async (request) => {
    if (request.includes("with plan as")) stopped ??= (await promise).stop();
  };
  resolve(await start({ pull: every(run) }));
  await until(() => stopped !== undefined);
  await stopped;
  expect(begun).toBe(0);
  expect(outcomes()).toEqual(["stopped"]);
  await start({ pull: every(run) });
  await until(() => begun === 1);
});

test("while the database is away nothing runs, one line says so, and it goes on by itself", async () => {
  postgres.before = () => postgres.cut();
  await expect(start({ pull: every(async () => {}) })).rejects.toThrow("the database cannot be used");
  postgres.before = undefined;
  await start({ pull: every(async () => {}) });
  postgres.before = () => postgres.cut();
  await until(() => log.length === 1);
  await rounds();
  expect(log).toHaveLength(1);
  expect(log[0]).toMatchObject({ level: "error", event: "jobs", error: expect.stringContaining("DatabaseUnavailable") });
  expect(log[0]?.["job"]).toBeUndefined();
  postgres.before = undefined;
  await lastBegan("pull");
  await until(() => log.length === 2);
  expect(outcomes()).toEqual(["succeeded"]);
  // The next time it is away is told again.
  postgres.before = () => postgres.cut();
  await until(() => log.length === 3);
  expect(log[2]).toMatchObject({ event: "jobs" });
});

test("the end of a run is noted once the database is back, and the run is not repeated", async () => {
  await lastBegan("pull");
  let runs = 0;
  await start({
    pull: every(async () => {
      runs += 1;
      postgres.before = () => postgres.cut();
    }),
  });
  await until(() => log.length === 2);
  expect(log.map(({ event }) => event)).toEqual(["job", "jobs"]);
  postgres.before = undefined;
  await until(async () => (await state("pull")).succeededAt);
  await rounds();
  expect(runs).toBe(1);
});

test("a claim whose answer got lost is taken up again, not left for lost", async () => {
  await lastBegan("first", "3 days");
  await lastBegan("second", "2 days");
  let claim = "";
  let cuts = 0;
  postgres.before = async (request) => {
    if (request.includes("with plan as")) claim = request;
    if (claim === "" || cuts > 0 || !request.includes("commit")) return;
    cuts += 1;
    // The commit reaches the database, its answer never leaves.
    await postgres.pglite.exec("commit");
    postgres.cut();
  };
  await start({ first: every(async () => {}), second: every(async () => {}) });
  await until(() => outcomes().length === 2);
  expect(cuts).toBe(1);
  // Not the other one, which waits longer now.
  expect(log.map(({ event, job, outcome }) => [event, job, outcome])).toEqual([
    ["jobs", undefined, undefined],
    ["job", "first", "succeeded"],
    ["job", "second", "succeeded"],
  ]);
});

test("a job that is gone from the code stays in the table and out of the states", async () => {
  await lastBegan("old");
  await start({ pull: every(async () => {}) });
  await rounds();
  expect(log).toEqual([]);
  expect((await jobStates(db.sql, { pull: {} })).map(({ name }) => name)).toEqual(["pull"]);
});

test("without jobs nothing asks the database, and without the table the error names the migration", async () => {
  await db.sql`drop table kit_jobs`;
  await start({});
  await rounds();
  expect(log).toEqual([]);
  await expect(start({ pull: every(async () => {}) })).rejects.toThrow("0002_create_kit_jobs.sql");
});

test("a daily job begins within its hour, one of every few minutes at a minute that follows from the names", async () => {
  /** Whether a run is due at `now` when the last one began at `began`: the claim, with the database's clock put aside. */
  const due = async (job: Partial<Job<Context>>, app: string, began: string, now: string) => {
    let taken = false;
    const sql = (async (text: TemplateStringsArray, ...values: unknown[]) => {
      if (!text[0]?.includes("with plan as")) return [];
      const query = text.reduce((all, part, index) => `${all}$${index}${part}`).replaceAll("now()", `'${now}'::timestamptz`);
      const { rows } = await postgres.pglite.query(query, values.map((value) => (Array.isArray(value) ? JSON.stringify(value) : value)));
      taken ||= rows.length > 0;
      return [];
    }) as Sql;
    await postgres.pglite.query("delete from kit_jobs");
    await postgres.pglite.query("insert into kit_jobs (name, started_at) values ('j', $1)", [began]);
    const runner = await startJobs({ j: { limitSeconds: 60, run: async () => {}, ...job } as unknown as Job<Context> }, { sql }, { app, pollMs: 60_000 });
    await runner.stop();
    return taken;
  };
  const daily = { dailyHour: 2 };
  expect(await due(daily, "web", "2026-03-01T02:59:59Z", "2026-03-02T01:59:59Z")).toBe(false);
  expect(await due(daily, "web", "2026-03-01T02:59:59Z", "2026-03-02T03:00:00Z")).toBe(true);
  expect(await due(daily, "web", "2026-03-02T03:00:00Z", "2026-03-03T01:59:59Z")).toBe(false);

  const minuteOf = async (app: string) => {
    for (let minute = 0; minute < 60; minute += 1) {
      const at = (seconds: number) => new Date(Date.UTC(2026, 2, 1, 10, minute, seconds)).toISOString();
      if (await due({ everyMinutes: 60 }, app, at(0), at(60))) return minute;
    }
    throw new Error("never due");
  };
  const minutes = [await minuteOf("web"), await minuteOf("shop"), await minuteOf("blog")];
  expect(new Set(minutes).size).toBeGreaterThan(1);
  expect(await minuteOf("web")).toBe(minutes[0] ?? Number.NaN);
}, 60_000);

test("a job that cannot run stops the start with its name and the reason", async () => {
  const refused = (name: string, job: object) => startJobs({ [name]: { limitSeconds: 60, run: async () => {}, ...job } as unknown as Job<Context> }, { sql: db.sql });
  for (const name of ["", "Pull", "pull_data", "-a", "a-", "1a", "a".repeat(33)]) await expect(refused(name, { everyMinutes: 60 })).rejects.toThrow("a name has");
  for (const job of [{}, { everyMinutes: 60, dailyHour: 2 }]) await expect(refused("pull", job)).rejects.toThrow('job "pull": give');
  for (const everyMinutes of [0, -1, 1.5, 1441, Number.NaN]) await expect(refused("pull", { everyMinutes })).rejects.toThrow("from 1 to 1440");
  for (const dailyHour of [-1, 24, 2.5]) await expect(refused("pull", { dailyHour })).rejects.toThrow("from 0 to 23");
  for (const limitSeconds of [0, 61, 1.5, Number.NaN]) await expect(refused("pull", { everyMinutes: 1, limitSeconds })).rejects.toThrow("from 1 to 60");
  await expect(refused("pull", { dailyHour: 2, limitSeconds: 3601 })).rejects.toThrow("from 1 to 3600");
});
