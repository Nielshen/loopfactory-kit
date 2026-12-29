/**
 * Jobs: what the app does by itself, on a schedule, inside its own process.
 *
 * - **Whether a job is due, and who runs it,** is decided by the database in
 *   one statement on the job's row in `kit_jobs`, by the database's clock. So
 *   two copies of the app, as during a release, do not both begin a run, and
 *   the clocks of their machines do not matter.
 * - **A run has a lease,** a little longer than its time limit. When a process
 *   dies in the middle, the job is free again once the lease is over, and
 *   begins at its next time: not at once, or a run that takes the process down
 *   would do so again and again.
 * - **At least once, not exactly once.** A run can end after its work and
 *   before that is noted, so a job must be safe to repeat.
 * - **At the time limit, and when the app stops,** the job's `signal` is
 *   aborted. Nothing can end code that ignores it. While such a run goes on,
 *   this process does not begin the job again, so a run that hangs for good
 *   stops its job until the next start. Another copy of the app does begin it,
 *   and then **two run at once**. Code that never waits (`while (true)`) stops
 *   the whole app.
 * - A process runs one job at a time; a second one that is due waits.
 *
 * It works only while the app runs, so an app with jobs must not sleep.
 */
import { createHash } from "node:crypto";
import { ConfigError, DatabaseUnavailable, type Sql, sqlState } from "./db.ts";
import { describe } from "./endpoint.ts";

/** When: every so many minutes, or once a day in that hour (UTC). The exact minute follows from the names of app and job. */
export type Schedule = { readonly everyMinutes: number; readonly dailyHour?: never } | { readonly dailyHour: number; readonly everyMinutes?: never };

export type Job<Context> = Schedule & {
  /** Then `signal` is aborted, and the run counts as failed. At most the time between two runs, and an hour. */
  readonly limitSeconds: number;
  /** Must be safe to repeat, and must stop once `signal` is aborted: hand it on, or call `signal.throwIfAborted()` before each step. */
  run(context: Context & { readonly signal: AbortSignal }): Promise<unknown>;
};

/** By name: small letters, digits and `-`, at most 32. A new name is a new job. */
export type Jobs<Context> = Readonly<Record<string, Job<Context>>>;

export interface JobState {
  readonly name: string;
  readonly running: boolean;
  readonly startedAt: Date | null;
  readonly succeededAt: Date | null;
  /** The job fails now if this is later than `succeededAt`. */
  readonly failedAt: Date | null;
  /** Of the last run that failed, kept after a success. For you: it can hold values and names of hosts. */
  readonly error: string | null;
}

export interface JobRunner {
  /** Begins nothing more, aborts the run that is on, and waits up to 5 s for it. It runs again at the next start. */
  stop(): Promise<void>;
}

/**
 * One line for each run that ended, always with these fields: `event` is
 * `job`, `job` its name, `ms` how long, and `outcome` one of
 *
 * - `succeeded`
 * - `failed`: it threw
 * - `timeout`: over its limit
 * - `stopped`: the app stopped in the middle; it runs again
 * - `lost`: the process of an earlier run died in it. Without `ms`.
 *
 * `every` is the time from one run to the next, `sinceSuccess` that since the
 * last success, or since the job is there if it had none; both in seconds,
 * by the database's clock. So each line says by itself whether the job is late.
 *
 * `level` is `error` for `failed`, `timeout` and `lost`. With `event` `jobs`
 * and without `job`: the table cannot be read or written, so nothing runs.
 */
export type JobLog = (entry: Record<string, unknown>) => void;

export interface JobOptions {
  readonly log?: JobLog;
  /** The app's name, for the minute; default `LF_APP`. */
  readonly app?: string;
  /** How often to ask what is due: a run begins up to this much late. */
  readonly pollMs?: number;
  /** How long an aborted run may take to stop. */
  readonly graceMs?: number;
  /** What a lease lasts beyond the limit: longer than `graceMs` and the note of the end. */
  readonly marginSeconds?: number;
}

const DEFAULTS = { pollMs: 30_000, graceMs: 5_000, marginSeconds: 30 };
const RETRY_MS = 5_000;
const MAX_LIMIT_SECONDS = 3600;
const MAX_ERROR = 500;
const NAME = /^[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const LOST = "the run did not end: its process died, or could not note the end";

/** Begins with what is due now. Throws ConfigError for a job that cannot run, and without the table. */
export async function startJobs<Context extends { readonly sql: Sql }>(jobs: Jobs<Context>, context: Context, options: JobOptions = {}): Promise<JobRunner> {
  const { sql } = context;
  const { pollMs, graceMs, marginSeconds } = { ...DEFAULTS, ...options };
  const log = options.log ?? ((entry) => console.error(JSON.stringify(entry)));
  const app = options.app ?? process.env["LF_APP"] ?? "app";
  const plan = Object.entries(jobs).map(([name, job]) => planned(app, name, job, marginSeconds));
  if (plan.length === 0) return { stop: async () => {} };
  await register(sql, plan);

  const stopping = new AbortController();
  /** Jobs with a run here that goes on past its limit. */
  const unended = new Set<string>();
  let away = false;
  /** Once, not every few seconds, while the database is away. */
  const missed = (error: unknown) => {
    if (!away) log({ level: "error", event: "jobs", ...describe(error) });
    away = true;
  };

  const run = async ({ name, every, sinceSuccess }: Claimed, id: string) => {
    // The claim names only what the plan holds.
    const job = jobs[name] as Job<Context>;
    const from = performance.now();
    const end = await attempt((signal) => job.run({ ...context, signal }), job.limitSeconds, graceMs, stopping.signal);
    const failed = end.outcome === "failed" || end.outcome === "timeout";
    const ms = Math.round(performance.now() - from);
    log({
      level: failed ? "error" : "info",
      event: "job",
      job: name,
      outcome: end.outcome,
      ms,
      every,
      sinceSuccess: end.outcome === "succeeded" ? 0 : Math.round(sinceSuccess + ms / 1000),
      ...(failed ? describe(end.error) : {}),
    });
    if (end.goesOn !== undefined) {
      unended.add(name);
      void end.goesOn.then(() => unended.delete(name));
    }
    const until = from + (job.limitSeconds + marginSeconds) * 1000;
    for (;;) {
      try {
        return await note(sql, name, id, end, marginSeconds);
      } catch (error) {
        missed(error);
        if (!(error instanceof DatabaseUnavailable) || stopping.signal.aborted || performance.now() > until) return;
        await pause(RETRY_MS, stopping.signal);
      }
    }
  };

  const loop = async () => {
    let id = crypto.randomUUID();
    while (!stopping.signal.aborted) {
      let claimed: Claimed | undefined;
      try {
        claimed = await claim(
          sql,
          plan.filter(({ name }) => !unended.has(name)),
          id,
        );
        away = false;
      } catch (error) {
        missed(error);
      }
      if (claimed === undefined) {
        await pause(pollMs, stopping.signal);
        continue;
      }
      const { name, every, sinceSuccess } = claimed;
      if (claimed.lost) log({ level: "error", event: "job", job: name, outcome: "lost", every, sinceSuccess: Math.round(sinceSuccess), error: LOST });
      await run(claimed, id);
      id = crypto.randomUUID();
    }
  };

  const ended = loop();
  return {
    stop() {
      stopping.abort(new Error("the app stops"));
      return ended;
    },
  };
}

/** What became of the jobs, for a page of the app. One that never ran has no `startedAt`. */
export function jobStates(sql: Sql, jobs: Readonly<Record<string, unknown>>): Promise<JobState[]> {
  return sql<JobState>`
    select name, started_at as "startedAt", succeeded_at as "succeededAt",
      coalesce(lease_until > now(), false) as running,
      case when lease_until <= now() and not again then lease_until else failed_at end as "failedAt",
      case when lease_until <= now() and not again then ${LOST} else error end as error
    from kit_jobs where name = any(${Object.keys(jobs)}::text[]) order by name`;
}

/** A job as the claim needs it: times in seconds, `at` within `every`, counted from midnight UTC. */
interface Planned {
  readonly name: string;
  readonly every: number;
  readonly at: number;
  readonly lease: number;
}

function planned(app: string, name: string, { everyMinutes, dailyHour, limitSeconds }: Schedule & { readonly limitSeconds: number }, margin: number): Planned {
  const refuse = (what: string) => new ConfigError(`job ${JSON.stringify(name)}: ${what}`);
  if (!NAME.test(name)) throw refuse("a name has small letters, digits and `-`, begins with a letter, ends with no `-`, and has at most 32 characters");
  if ((everyMinutes === undefined) === (dailyHour === undefined)) throw refuse("give `everyMinutes` or `dailyHour`");
  if (everyMinutes !== undefined && !within(everyMinutes, 1, 1440)) throw refuse("`everyMinutes` is a whole number from 1 to 1440");
  if (dailyHour !== undefined && !within(dailyHour, 0, 23)) throw refuse("`dailyHour` is a whole number from 0 to 23");
  const every = everyMinutes === undefined ? 86_400 : everyMinutes * 60;
  const longest = Math.min(MAX_LIMIT_SECONDS, every);
  if (!within(limitSeconds, 1, longest)) throw refuse(`\`limitSeconds\` is a whole number from 1 to ${longest}`);
  const spread = spreadOf(app, name);
  return { name, every, at: dailyHour === undefined ? spread % every : dailyHour * 3600 + (spread % 3600), lease: limitSeconds + margin };
}

/** Not all apps of a machine at the full hour: a job's second is this, within its hour or its interval. Exported for its test. */
export const spreadOf = (app: string, name: string): number => createHash("sha256").update(`${app}/${name}`).digest().readUInt32BE();

const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

/** A new job waits for its first time. */
async function register(sql: Sql, plan: readonly Planned[]): Promise<void> {
  try {
    await sql`insert into kit_jobs (name) select unnest(${plan.map(({ name }) => name)}::text[]) on conflict do nothing`;
  } catch (error) {
    if (sqlState(error) !== "42P01") throw error;
    throw new ConfigError("the table kit_jobs is missing. Take 0002_create_kit_jobs.sql of the kit's bun-app template as your next migration.");
  }
}

interface Claimed {
  readonly name: string;
  /** The run before it never ended. */
  readonly lost: boolean;
  readonly every: number;
  /** In seconds, as the run begins. */
  readonly sinceSuccess: number;
}

/**
 * Takes the job that waits longest of those that are due: its last run began
 * before its latest time. So however many times passed, it runs once.
 *
 * The row lock and the second look at the row under it keep a copy of the app
 * that asks at the same moment from taking it too. An answer that got lost is
 * no lost run: asking again with the same `id` gives the same job.
 */
async function claim(sql: Sql, plan: readonly Planned[], id: string): Promise<Claimed | undefined> {
  const [claimed] = await sql<Claimed>`
    with plan as (
      select name, every, lease, to_timestamp(floor((extract(epoch from now()) - at) / every) * every + at) as due
      from jsonb_to_recordset(${plan}::jsonb) as p (name text, every int, at int, lease int)
    ), next as (
      select j.name, plan.every, plan.lease, j.lease_until as before,
        j.lease_until is not null and not j.again and j.run is distinct from ${id}::uuid as lost
      from kit_jobs j join plan on plan.name = j.name
      where (j.run = ${id}::uuid and j.lease_until is not null)
        or ((j.lease_until is null or j.lease_until <= now()) and (j.again or coalesce(j.started_at, j.created_at) < plan.due))
      order by j.run is not distinct from ${id}::uuid desc, coalesce(j.started_at, j.created_at), j.name
      limit 1
      for update of j skip locked
    )
    update kit_jobs k
    set run = ${id}::uuid, lease_until = now() + next.lease * interval '1 second', started_at = now(), again = false,
      failed_at = case when next.lost then next.before else k.failed_at end,
      error = case when next.lost then ${LOST} else k.error end
    from next where k.name = next.name
    returning k.name, next.lost, next.every, extract(epoch from now() - coalesce(k.succeeded_at, k.created_at))::float8 as "sinceSuccess"`;
  return claimed;
}

interface End {
  readonly outcome: "succeeded" | "failed" | "timeout" | "stopped";
  readonly error?: unknown;
  /** It ignored its signal: settles once it ends after all. */
  readonly goesOn?: Promise<unknown>;
}

/** One run, until it ends or has ignored its signal for `graceMs`. Never throws. */
async function attempt(run: (signal: AbortSignal) => Promise<unknown>, limitSeconds: number, graceMs: number, stopping: AbortSignal): Promise<End> {
  if (stopping.aborted) return { outcome: "stopped" };
  const limit = new AbortController();
  const signal = AbortSignal.any([limit.signal, stopping]);
  const aborted = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
  const late = new Error(`over the time limit of ${limitSeconds} s`);
  const timer = setTimeout(() => limit.abort(late), limitSeconds * 1000);
  const result = (async () => run(signal))().then(
    (): End => ({ outcome: "succeeded" }),
    (error: unknown): End => ({ outcome: "failed", error }),
  );
  let end = await Promise.race([result, aborted]);
  // From here on a stop stays a stop, however long the run takes to obey.
  clearTimeout(timer);
  end ??= await Promise.race([result, Bun.sleep(graceMs).then(() => undefined)]);
  if (end?.outcome === "succeeded" || (end !== undefined && !signal.aborted)) return end;
  const rest = end === undefined ? { goesOn: result } : {};
  if (!limit.signal.aborted) return { outcome: "stopped", ...rest };
  if (end !== undefined) return { outcome: "timeout", error: late };
  return { outcome: "timeout", error: new Error(`${late.message}; it ignored its signal and went on, so that copy of the app did not begin the job again before it ended`), ...rest };
}

/** Only if the row is still this run's. */
async function note(sql: Sql, name: string, id: string, { outcome, error, goesOn }: End, marginSeconds: number): Promise<void> {
  const stopped = outcome === "stopped";
  const failed = outcome === "failed" || outcome === "timeout";
  const text = failed ? String(describe(error)["error"]).replaceAll("\0", "").slice(0, MAX_ERROR) : null;
  // A stopped process is gone in a moment: until then the lease keeps the next one away from what still runs.
  await sql`
    update kit_jobs
    set lease_until = case when ${stopped && goesOn !== undefined}::boolean then now() + ${marginSeconds}::int * interval '1 second' end,
      again = ${stopped}::boolean,
      succeeded_at = case when ${outcome === "succeeded"}::boolean then now() else succeeded_at end,
      failed_at = case when ${failed}::boolean then now() else failed_at end,
      error = case when ${failed}::boolean then ${text}::text else error end
    where name = ${name} and run = ${id}::uuid`;
}

/** Ends early once `signal` is aborted. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
  });
}
