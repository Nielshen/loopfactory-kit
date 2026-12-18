#!/usr/bin/env bun
/**
 * `lf-kit`: keeps a copy of a kit template up to date.
 *
 *   lf-kit update --to <version> --commit <40-hex> [--dir <copy>] [--app <name>] [--kit <clone>]
 *   lf-kit verify [--dir <copy>]
 *
 * `update` takes the template at the commit, which must be the kit's
 * version `--to`, from GitHub, or from a local clone of the kit with
 * `--kit`. It exits 0 when every file merged cleanly, 1 when conflicts are
 * left marked, 2 when it could not update (a wrong call, a bad lock, a
 * refused fetch or path; nothing written). `verify` exits 0 when the
 * protected core is the kit's, 1 when it is not, 2 when it cannot tell.
 */
import { runUpdate } from './update.ts';
import { verifyCopy } from './verify.ts';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Whether `update` may fetch from GitHub; false in the tests. */
  readonly network: boolean;
}

const USAGE = [
  'usage: lf-kit update --to <version> --commit <40-hex commit> [--dir <copy>] [--app <name>] [--kit <local kit clone>]',
  '       lf-kit verify [--dir <copy>]',
].join('\n');

const FLAGS: Record<string, readonly string[]> = {
  update: ['--to', '--commit', '--dir', '--app', '--kit'],
  verify: ['--dir'],
};

function parseFlags(command: string, args: readonly string[]): Map<string, string> | undefined {
  const allowed = FLAGS[command];
  if (allowed === undefined) return undefined;
  const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index] ?? '';
    const value = args[index + 1];
    if (!allowed.includes(flag) || value === undefined || flags.has(flag)) return undefined;
    flags.set(flag, value);
  }
  return flags;
}

/** Runs `lf-kit` and returns its exit code. */
export async function runCli(args: readonly string[], io: CliIo): Promise<number> {
  const [command = '', ...rest] = args;
  const flags = parseFlags(command, rest);
  if (flags === undefined) {
    io.err(USAGE);
    return 2;
  }
  const dir = flags.get('--dir') ?? '.';
  if (command === 'verify') {
    const result = await verifyCopy(dir);
    if (typeof result === 'string') {
      io.err(`lf-kit verify: ${result}`);
      return 2;
    }
    for (const problem of result.problems) io.err(`${problem}`);
    if (!result.ok) {
      io.err(`lf-kit verify: the protected core differs from the kit's in ${result.problems.length} place(s)`);
      return 1;
    }
    io.out(`lf-kit verify: the protected core is the kit's (${result.checked} file(s))`);
    return 0;
  }
  const to = flags.get('--to');
  const commit = flags.get('--commit');
  if (to === undefined || commit === undefined) {
    io.err(USAGE);
    return 2;
  }
  const app = flags.get('--app');
  const kit = flags.get('--kit');
  const result = await runUpdate({
    dir,
    to,
    commit,
    network: io.network,
    env: io.env,
    ...(app === undefined ? {} : { app }),
    ...(kit === undefined ? {} : { kit }),
  });
  if (typeof result === 'string') {
    io.err(`lf-kit update: ${result}`);
    return 2;
  }
  for (const note of result.notes) io.err(`note: ${note}`);
  for (const { path, action, note } of result.outcomes) io.out(`${action.padEnd(8)} ${path}${note === undefined ? '' : `: ${note}`}`);
  if (result.conflicts.length > 0) {
    io.err(`lf-kit update: ${result.conflicts.length} file(s) left with conflicts; resolve them, then run lf-kit verify`);
    return 1;
  }
  io.out(`lf-kit update: at ${result.lock.template} ${result.lock.version} (${result.lock.commit})`);
  return 0;
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2), {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    env: process.env,
    network: true,
  });
  process.exit(code);
}
