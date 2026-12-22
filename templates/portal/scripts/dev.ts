/**
 * `bun run dev`: the whole stack on this machine.
 *
 * | Process | Address | What |
 * |---|---|---|
 * | `nats-server -js` | 127.0.0.1:4222 | the platform's NATS, with the chat's stream and bucket |
 * | the fake capabilities | on that NATS | `identity`, `delivery` and `insight` from a scenario |
 * | the fake login page | https://127.0.0.1:8001 | in place of Zitadel; self-signed, trust it once |
 * | `cargo run` | http://127.0.0.1:8000 | the server; built and started again on a change under `src/`, `crates/` or `Cargo.toml` |
 * | Vite | http://localhost:5173 | the UI, sending `/api` and `/auth` to the server |
 *
 *   bun run dev [--scenario <name>] [--clock now|fixture]
 *
 * `--scenario` is the one the login page preselects; pick another there,
 * or add `?scenario=` and `?fault=<capability>:<timeout|none|malformed|slow>`
 * to its address. Every sign-in is one session in one scenario.
 *
 * Sessions survive a restart of the server: they live in the fake. A UI
 * change needs nothing: Vite serves it.
 *
 * Needs on PATH: nats-server, openssl, cargo (rustup reads
 * rust-toolchain.toml). Logs of nats-server and the fake go to
 * target/lf-dev/. Ctrl-C stops everything this script started, and
 * nothing else.
 */
import { mkdirSync, watch } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { SCENARIOS, type ScenarioName } from '@loopfactory/console-protocol/scenarios';
import type { Subprocess } from 'bun';
import { type LocalPlatform, root, startPlatform } from './platform.ts';

const { values } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'default' },
    clock: { type: 'string', default: 'now' },
  },
});
if (values.clock !== 'now' && values.clock !== 'fixture') throw new Error('--clock is now or fixture');
const clock = values.clock;
const isScenario = (name: string): name is ScenarioName => (SCENARIOS as readonly string[]).includes(name);
if (!isScenario(values.scenario)) throw new Error(`--scenario is one of ${SCENARIOS.join(', ')}`);
const scenario = values.scenario;

const NATS = '127.0.0.1:4222';
const UI = 'http://localhost:5173';
const work = join(root, 'target', 'lf-dev');
mkdirSync(work, { recursive: true });

/** Whether something already listens on `port` of 127.0.0.1. */
async function taken(port: number): Promise<boolean> {
  try {
    const socket = await Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

for (const [port, what] of [
  [4222, 'nats-server'],
  [8000, 'the server'],
  [8001, 'the fake login page'],
  [5173, 'Vite'],
] as const) {
  if (await taken(port)) {
    console.error(`dev: port ${port} (${what}) is in use; stop what runs there first`);
    process.exit(1);
  }
}

const children: Subprocess[] = [];
let platform: LocalPlatform | undefined;
let stopping = false;

async function stop(code: number): Promise<never> {
  if (!stopping) {
    stopping = true;
    await platform?.stop().catch(() => undefined);
    // Only the processes this script started, by their own handles.
    for (const child of children) child.kill();
    await Promise.all(children.map((child) => child.exited));
  }
  process.exit(code);
}
process.on('SIGINT', () => void stop(0));
process.on('SIGTERM', () => void stop(0));

/** Children that end on purpose, to be started again. */
const restarting = new Set<Subprocess>();

/**
 * Starts a child; when one ends, everything ends, except a child that
 * `waitsForChange` (the server after a failed build): it starts again on the
 * next change, and the sessions in the fake live on.
 */
function start(
  name: string,
  command: string[],
  options: { cwd?: string; log?: string; waitsForChange?: boolean; env?: Record<string, string> } = {},
): Subprocess {
  const child = Bun.spawn(command, {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...options.env },
    stdin: 'ignore',
    stdout: options.log === undefined ? 'inherit' : Bun.file(options.log),
    stderr: options.log === undefined ? 'inherit' : Bun.file(options.log),
  });
  children.push(child);
  void child.exited.then((code) => {
    if (stopping || restarting.delete(child)) return;
    console.error(`dev: ${name} exited with ${code}${options.log === undefined ? '' : `; see ${options.log}`}`);
    if (options.waitsForChange === true) {
      children.splice(children.indexOf(child), 1);
      console.error(`dev: ${name} starts again on the next change under src/, crates/ or Cargo.toml`);
      return;
    }
    void stop(code === 0 ? 1 : code);
  });
  return child;
}

try {
  start('nats-server', ['nats-server', '-js', '-a', '127.0.0.1', '-p', '4222', '-sd', join(work, 'jetstream')], {
    log: join(work, 'nats.log'),
  });
  const fakeLog = Bun.file(join(work, 'fake.log')).writer();
  platform = await startPlatform({
    nats: NATS,
    appOrigin: UI,
    loginPort: 8001,
    scenario,
    clock,
    log: (line) => {
      fakeLog.write(`${new Date().toISOString()} ${line}\n`);
      fakeLog.flush();
    },
    // The fake does not reconnect; nats-server is this script's child, and
    // when it ends, everything ends.
    onError: (line) => console.error(`dev: nats-server answered ${line}; restart bun run dev if the console stops answering`),
  });
  // `cargo run` becomes the server itself, so a signal to the child reaches it.
  const startServer = () =>
    start('the server', ['cargo', 'run', '--quiet'], {
      waitsForChange: true,
      env: { NATS_URL: `nats://${NATS}`, BIND: '127.0.0.1', PORT: '8000', ORIGIN: UI },
    });
  let server = startServer();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const restartServer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (stopping) return;
      console.log('dev: a Rust source changed; building and starting the server again');
      const old = server;
      restarting.add(old);
      old.kill();
      void old.exited.then(() => {
        if (children.includes(old)) children.splice(children.indexOf(old), 1);
        if (!stopping) server = startServer();
      });
    }, 500);
  };
  for (const dir of ['src', 'crates']) watch(join(root, dir), { recursive: true }, restartServer);
  watch(join(root, 'Cargo.toml'), restartServer);
  start('Vite', ['bun', 'run', 'dev'], { cwd: join(root, 'web') });
  console.log(
    [
      '',
      `dev: open ${UI}. Sign in on the fake login page ${platform.fake.loginOrigin}`,
      '     (self-signed: trust it once). It offers each scenario\'s accounts and faults,',
      '     e.g. ?fault=insight:timeout. The first build of the server takes a while.',
      `     Logs of nats-server and the fake: ${work}. Ctrl-C stops everything.`,
      '',
    ].join('\n'),
  );
} catch (error) {
  console.error(`dev: ${error instanceof Error ? error.message : String(error)}`);
  await stop(1);
}
