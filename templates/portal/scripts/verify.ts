/**
 * `bun run verify`: every level of the console's tests that runs on one
 * machine, each timed, into artifacts/verify/summary.json.
 *
 * | Level | What | Command |
 * |---|---|---|
 * | 1–4 | domain, contract, routes, server, NATS and seam: native Rust | `cargo nextest run --locked` |
 * | 5 | the web's units, components and a11y | `bun run --cwd web test` |
 * | 6 | the release server on a local nats-server with the fake capabilities: health, sign-in, session, projects, chat, faults; the browser journeys (e2e/) on the same stack; then the stop on SIGTERM, no fake in the build, size budgets, the NATS tests on a real server | `test/smoke.sh --journeys` |
 *
 * The summary names each acceptance criterion a journey proves (`AC-7: …`)
 * with pass or fail, and every journey with its project, time and what the
 * guard found, let through or proved with a planted fault.
 *
 *   bun run verify [--levels 1-4,5,6]
 *
 * Needs on PATH what each level needs: cargo-nextest; bun;
 * nats-server, openssl and curl for level 6, and a Chromium
 * headless shell (CHROMIUM_PATH, or `bun x playwright install --only-shell
 * chromium` once). A missing tool fails its level, and the others still
 * run.
 */
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { JSONReport } from '@playwright/test/reporter';
import { criteria, type Journey, journeys } from '../e2e/harness.ts';
import { root } from './platform.ts';

interface Level {
  level: string;
  name: string;
  command: string[];
  cwd: string;
}

const LEVELS: readonly Level[] = [
  { level: '1-4', name: 'native Rust: domain, contract, routes, server, NATS, seam', command: ['cargo', 'nextest', 'run', '--locked'], cwd: root },
  { level: '5', name: 'web units, components, a11y', command: ['bun', 'run', 'test'], cwd: join(root, 'web') },
  {
    level: '6',
    name: 'the release server with the fake capabilities, and the browser journeys',
    command: ['test/smoke.sh', '--journeys'],
    cwd: root,
  },
];

interface Result {
  level: string;
  name: string;
  ok: boolean;
  ms: number;
  command: string;
  detail?: string;
}

const { values } = parseArgs({ options: { levels: { type: 'string', default: LEVELS.map((l) => l.level).join(',') } } });
const wanted = new Set(values.levels.split(',').map((l) => l.trim()));
const unknown = [...wanted].filter((l) => !LEVELS.some((level) => level.level === l));
if (unknown.length > 0) {
  console.error(`verify: unknown level ${unknown.join(', ')}; levels are ${LEVELS.map((l) => l.level).join(', ')}`);
  process.exit(2);
}

const out = join(root, 'artifacts', 'verify');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const started = new Date();
const clock = performance.now();
const results: Result[] = [];
for (const level of LEVELS.filter((l) => wanted.has(l.level))) {
  console.log(`verify: level ${level.level}, ${level.name}`);
  const begun = performance.now();
  let ok = false;
  let detail: string | undefined;
  try {
    const child = Bun.spawn(level.command, { cwd: level.cwd, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' });
    const code = await child.exited;
    ok = code === 0;
    if (!ok) detail = `exited with ${code}`;
  } catch (error) {
    // Such as a tool not on PATH.
    detail = error instanceof Error ? error.message : String(error);
  }
  const ms = Math.round(performance.now() - begun);
  results.push({ level: level.level, name: level.name, ok, ms, command: level.command.join(' '), ...(detail === undefined ? {} : { detail }) });
  console.log(`${ok ? 'ok  ' : 'FAIL'} level ${level.level} (${ms} ms)${detail === undefined ? '' : `: ${detail}`}`);
}

// The journeys of level 6, from Playwright's report.
let ran: Journey[] = [];
const report = Bun.file(join(out, 'playwright.json'));
if (wanted.has('6') && (await report.exists())) ran = journeys((await report.json()) as JSONReport);
const journeysOk = !wanted.has('6') || (ran.length > 0 && ran.every((j) => j.ok));

const ok = results.length > 0 && results.every((r) => r.ok) && journeysOk;
const summary = {
  schema: 1,
  app: 'portal',
  ok,
  startedAt: started.toISOString(),
  ms: Math.round(performance.now() - clock),
  levels: results,
  browser: ran.find((j) => j.browser !== null)?.browser ?? null,
  acceptance: criteria(ran),
  journeys: ran,
};
await Bun.write(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
for (const [id, c] of Object.entries(summary.acceptance)) {
  // Passed only with findings let through: green for the gate, not proven.
  const state = !c.ok ? 'FAIL' : c.proven ? 'ok  ' : 'ok, not proven:';
  const excused = c.excused > 0 ? `, ${c.excused} findings excused` : '';
  console.log(`${state} ${id} (${c.journeys} journeys, ${c.ms} ms${excused})`);
}
console.log(`verify: ${ok ? 'green' : 'red'} in ${summary.ms} ms; artifacts/verify/summary.json`);
process.exit(ok ? 0 : 1);
