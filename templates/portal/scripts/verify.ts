/**
 * `bun run verify`: every level of the console's tests that runs on one
 * machine, each timed, into artifacts/verify/summary.json.
 *
 * | Level | What | Command |
 * |---|---|---|
 * | 1–4 | domain, contract, routes, seam and manifest: native Rust | `cargo nextest run --locked` |
 * | 5 | the web's units, components and a11y | `bun run --cwd web test` |
 * | 6 | the component under `wash dev` with the fake capabilities: sign-in, session, projects, chat, faults; then validate, no fake in the build, size budgets, WIT snapshot | `test/smoke.sh` |
 *
 * The browser journeys join level 6 with K11.
 *
 *   bun run verify [--levels 1-4,5,6]
 *
 * Needs on PATH what each level needs: cargo-nextest; bun; wash,
 * nats-server, wasm-tools and openssl for level 6. A missing tool fails
 * its level, and the others still run.
 */
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { root } from './platform.ts';

interface Level {
  level: string;
  name: string;
  command: string[];
  cwd: string;
}

const LEVELS: readonly Level[] = [
  { level: '1-4', name: 'native Rust: domain, contract, routes, seam', command: ['cargo', 'nextest', 'run', '--locked'], cwd: root },
  { level: '5', name: 'web units, components, a11y', command: ['bun', 'run', 'test'], cwd: join(root, 'web') },
  { level: '6', name: 'the component under wash dev with the fake capabilities', command: ['test/smoke.sh'], cwd: root },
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

const ok = results.length > 0 && results.every((r) => r.ok);
const summary = { schema: 1, app: 'portal', ok, startedAt: started.toISOString(), ms: Math.round(performance.now() - clock), levels: results };
await Bun.write(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(`verify: ${ok ? 'green' : 'red'} in ${summary.ms} ms; artifacts/verify/summary.json`);
process.exit(ok ? 0 : 1);
