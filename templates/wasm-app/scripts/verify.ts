/**
 * `bun run verify`: builds the component and runs it under `wash dev`
 * against a local `nats-server -js`, then the smoke checks (test/smoke.ts)
 * and the browser journeys (e2e/). Writes artifacts/verify/: summary.json,
 * the Playwright report, the logs, and a trace for each failed test.
 *
 * Needs on PATH: wash, nats-server, cargo (rustup reads
 * rust-toolchain.toml). Needs a Chromium headless shell for Playwright:
 * `bunx playwright install --only-shell chromium` once, or CHROMIUM_PATH
 * naming one, as CI pins it. Uses 127.0.0.1:4222 and :8000.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JSONReport, JSONReportSuite } from '@playwright/test/reporter';
import type { Subprocess } from 'bun';
import { type MiniNats, playPlatform, waitForApp } from '../test/platform.ts';

const root = join(import.meta.dir, '..');
const out = join(root, 'artifacts', 'verify');
const appUrl = 'http://127.0.0.1:8000';
const natsAddress = '127.0.0.1:4222';

interface Step {
  name: string;
  ok: boolean;
  ms: number;
  detail?: string;
}

interface Journey {
  title: string;
  project: string;
  ok: boolean;
  status: string;
  ms: number;
  browser: string | null;
  /** What the guard found and the test did not expect: empty when green. */
  findings: unknown;
  /** For a planted fault, what the guard found: the proof it turns red. */
  planted?: unknown;
}

const steps: Step[] = [];

async function step(name: string, run: () => Promise<string | undefined>): Promise<boolean> {
  const started = performance.now();
  let ok = true;
  let detail: string | undefined;
  try {
    detail = await run();
  } catch (error) {
    ok = false;
    detail = error instanceof Error ? error.message : String(error);
  }
  const ms = Math.round(performance.now() - started);
  steps.push({ name, ok, ms, ...(detail === undefined ? {} : { detail }) });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} (${ms} ms)${ok || detail === undefined ? '' : `: ${detail}`}`);
  return ok;
}

async function run(command: string[], env: Record<string, string> = {}): Promise<void> {
  const child = Bun.spawn(command, { cwd: root, env: { ...process.env, ...env }, stdout: 'inherit', stderr: 'inherit' });
  const code = await child.exited;
  if (code !== 0) throw new Error(`${command.join(' ')} exited with ${code}`);
}

/** The journeys of the Playwright JSON report, flattened. */
function journeys(report: JSONReport): Journey[] {
  const all: Journey[] = [];
  const walk = (suite: JSONReportSuite): void => {
    for (const spec of suite.specs) {
      for (const result of spec.tests) {
        const last = result.results.at(-1);
        const attached = (name: string): unknown => {
          const body = last?.attachments.find((a) => a.name === name)?.body;
          return body === undefined ? undefined : (JSON.parse(Buffer.from(body, 'base64').toString('utf8')) as unknown);
        };
        const planted = attached('planted.json');
        const browser = result.annotations.find((a) => a.type === 'browser')?.description;
        all.push({
          title: spec.title,
          project: result.projectName,
          // Per project: `spec.ok` is false for all projects if one failed.
          ok: result.status === 'expected' || result.status === 'flaky',
          status: last?.status ?? 'not run',
          ms: last?.duration ?? 0,
          browser: browser ?? null,
          findings: attached('findings.json') ?? null,
          ...(planted === undefined ? {} : { planted }),
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites) walk(suite);
  return all;
}

const started = new Date();
const clock = performance.now();
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const work = await mkdtemp(join(tmpdir(), 'verify-'));

const children: Subprocess[] = [];
let nats: MiniNats | undefined;
let natsError: string | undefined;
let ran: Journey[] = [];
try {
  children.push(
    Bun.spawn(['nats-server', '-js', '-a', '127.0.0.1', '-p', '4222', '-sd', join(work, 'js'), '-l', join(out, 'nats.log')]),
  );
  const washDev = Bun.spawn(['wash', 'dev', '--non-interactive'], {
    cwd: root,
    stdout: Bun.file(join(out, 'wash.log')),
    stderr: Bun.file(join(out, 'wash.err.log')),
  });
  children.push(washDev);
  const up = await step('build and start', async () => {
    // Kept up for the browser journeys; the smoke test plays it once more.
    // A -ERR from nats-server fails the run here instead of exiting, so
    // the cleanup below still runs.
    nats = await playPlatform(natsAddress, (line) => {
      natsError ??= `nats-server answered ${line}`;
      console.error(`FAIL ${natsError}`);
    });
    // The first build compiles every crate; a failed one ends `wash dev`.
    const ended = washDev.exited.then((code) =>
      Promise.reject(new Error(`wash dev exited with ${code}; see artifacts/verify/wash.log and wash.err.log`)),
    );
    // Handled by the race; once the app is up, the kill at the end is no error.
    ended.catch(() => undefined);
    await Promise.race([waitForApp(appUrl, 600_000), ended]);
    return undefined;
  });
  if (up) {
    await step('smoke', () => run(['bun', 'test/smoke.ts', appUrl, natsAddress]).then(() => undefined));
    // Under Bun, like everything else here: no Node.js needed.
    await step('browser', () =>
      run(['bun', 'x', '--bun', 'playwright', 'test', '-c', 'e2e/playwright.config.ts'], { APP_URL: appUrl }).then(() => undefined),
    );
    const report = Bun.file(join(out, 'playwright.json'));
    if (await report.exists()) ran = journeys((await report.json()) as JSONReport);
  }
} catch (error) {
  // Such as a missing `wash` or `nats-server`: recorded, then cleaned up.
  steps.push({ name: 'start', ok: false, ms: 0, detail: error instanceof Error ? error.message : String(error) });
} finally {
  nats?.close();
  // Only the processes this script started.
  for (const child of children) child.kill();
  await Promise.all(children.map((child) => child.exited));
  await rm(work, { recursive: true, force: true });
}

if (natsError !== undefined) steps.push({ name: 'platform', ok: false, ms: 0, detail: natsError });
const ok = steps.length === 3 && steps.every((s) => s.ok) && ran.length > 0 && ran.every((j) => j.ok);
const { name: app } = (await Bun.file(join(root, 'package.json')).json()) as { name: string };
const summary = {
  schema: 1,
  app,
  ok,
  startedAt: started.toISOString(),
  ms: Math.round(performance.now() - clock),
  browser: ran.find((j) => j.browser !== null)?.browser ?? null,
  steps,
  journeys: ran,
};
await Bun.write(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(`verify: ${ok ? 'green' : 'red'} in ${summary.ms} ms; artifacts/verify/summary.json`);
process.exit(ok ? 0 : 1);
