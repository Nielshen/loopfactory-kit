/**
 * For the tests: a throwaway kit repository with the fixture template pair
 * (`fixtures/old`, `fixtures/new`) as two commits, and a copy of the
 * template made at the first. No network.
 */
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitEnv, localRepo, readSnapshot, run } from './source.ts';
import type { GitRepo, Snapshot } from './source.ts';
import { createCopy } from './update.ts';

const FIXTURES = new URL('../fixtures/', import.meta.url).pathname;

export interface FixtureKit {
  readonly dir: string;
  readonly repo: GitRepo;
  readonly old: string;
  readonly next: string;
  readonly base: Snapshot;
  readonly update: Snapshot;
  dispose(): Promise<void>;
}

export async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await run(
    ['git', '-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, env: gitEnv(process.env) },
  );
  if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return new TextDecoder().decode(result.stdout).trim();
}

/** Commits the fixture `name` as the whole tree of `dir` and returns the commit. */
export async function commitTree(dir: string, name: string): Promise<string> {
  await git(dir, 'rm', '-rq', '--ignore-unmatch', '.');
  await cp(join(FIXTURES, name), dir, { recursive: true });
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-qm', name);
  return git(dir, 'rev-parse', 'HEAD');
}

export async function fixtureKit(): Promise<FixtureKit> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-kit-test-kit-'));
  await git(dir, 'init', '-q');
  const old = await commitTree(dir, 'old');
  const next = await commitTree(dir, 'new');
  const repo = localRepo(dir, process.env);
  const base = await readSnapshot(repo, { commit: old, path: 'templates/demo', template: 'demo' });
  const update = await readSnapshot(repo, { commit: next, path: 'templates/demo', template: 'demo' });
  if (typeof base === 'string' || typeof update === 'string') throw new Error(String(base) + String(update));
  return { dir, repo, old, next, base, update, dispose: () => rm(dir, { recursive: true, force: true }) };
}

/** A fresh copy of the fixture template at its old commit; `dispose` removes it. */
export async function fixtureCopy(kit: FixtureKit, app?: string): Promise<{ dir: string; dispose(): Promise<void> }> {
  const parent = await mkdtemp(join(tmpdir(), 'lf-kit-test-copy-'));
  const dir = join(parent, 'copy');
  await createCopy({ dir, snapshot: kit.base, ...(app === undefined ? {} : { app }) });
  return { dir, dispose: () => rm(parent, { recursive: true, force: true }) };
}
