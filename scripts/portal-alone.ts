#!/usr/bin/env bun
/**
 * Writes the portal as a directory that stands alone, so that it can lie in
 * a product repository (`apps/portal/`) and be built with that directory as
 * the whole build context:
 *
 *   bun scripts/portal-alone.ts <empty directory>
 *
 * It takes this repository's last commit, so the same commit gives the same
 * bytes, and uncommitted changes are left out (it says so). Three things differ from
 * `templates/portal` with its `kit.lock`: the workspace packages it needs lie
 * in `packages/`, `bun.lock` is the kit's without what only others need, and
 * the `Containerfile` builds in its own directory. The crates and
 * `Cargo.lock` lie in the template already. No network.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { localRepo, readSnapshot, resolveCommit, run } from '../packages/kit-update/src/source.ts';
import type { Snapshot } from '../packages/kit-update/src/source.ts';
import { createCopy } from '../packages/kit-update/src/update.ts';

const KIT = join(import.meta.dir, '..');
const PORTAL = 'templates/portal';
const repo = localRepo(KIT, process.env);

type Names = Readonly<Record<string, string>>;
interface Needs {
  readonly dependencies?: Names;
  readonly devDependencies?: Names;
  readonly optionalDependencies?: Names;
  readonly peerDependencies?: Names;
  readonly optionalPeers?: readonly string[];
}
interface Lock {
  readonly workspaces: Readonly<Record<string, Needs & { readonly name: string }>>;
  /** By the place in node_modules: `name`, or `parent/name` where a parent has a version of its own. */
  readonly packages: Readonly<Record<string, readonly [string, ...unknown[]]>>;
}

/** Writes the portal into `dir`, which must be empty or missing; returns the commit it is at. */
export async function writePortal(dir: string): Promise<string> {
  const commit = await resolveCommit(repo, 'HEAD');
  const portal = await snapshot(commit, PORTAL);
  const { text, packages } = lockOf(await git('show', `${commit}:bun.lock`));
  const licence = await git('show', `${commit}:LICENSE.md`);

  await createCopy({ dir, snapshot: portal });
  for (const path of packages)
    for (const [name, file] of (await snapshot(commit, path)).files) {
      const target = join(dir, path, name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.text, { mode: file.executable ? 0o755 : 0o644 });
    }
  await writeFile(join(dir, 'bun.lock'), text);
  await writeFile(join(dir, 'LICENSE-loopfactory-kit.md'), licence);

  const manifest = JSON.parse(portal.files.get('package.json')?.text ?? '') as object;
  await writeFile(
    join(dir, 'package.json'),
    `${JSON.stringify({ ...manifest, workspaces: ['web', 'packages/*'] }, undefined, 2)}\n`,
  );
  // A customer's build passes no build arguments: the defaults must fit.
  const parts = (portal.files.get('Containerfile')?.text ?? '').split(`ARG APP=${PORTAL}\n`);
  if (parts.length !== 3) throw new Error('the Containerfile does not name its directory in two stages');
  await writeFile(join(dir, 'Containerfile'), parts.join('ARG APP=.\n'));
  return commit;
}

async function git(...args: string[]): Promise<string> {
  const { code, stdout, stderr } = await run(['git', ...repo.args, ...args], { env: repo.env });
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${stderr}`);
  return new TextDecoder().decode(stdout);
}

/** What the written directory does not show about the commit it is from. */
async function warnings(commit: string): Promise<readonly string[]> {
  const changed = await git('status', '--porcelain', '--', PORTAL, 'packages', 'bun.lock');
  const remote = await git('branch', '--remotes', '--contains', commit);
  return [
    ...(changed === '' ? [] : ['uncommitted changes are left out']),
    ...(remote === '' ? ['the commit is on no remote branch: `lf-kit update` needs it there'] : []),
  ];
}

async function snapshot(commit: string, path: string): Promise<Snapshot> {
  const found = await readSnapshot(repo, { commit, path, template: path.slice(path.lastIndexOf('/') + 1) });
  if (typeof found === 'string') throw new Error(found);
  return found;
}

/**
 * The kit's `bun.lock` with the portal as its root, and the directories of
 * the workspace packages that it needs. Lines are kept as Bun wrote them, so
 * every version and hash is the kit's.
 */
export function lockOf(kit: string): { readonly text: string; readonly packages: readonly string[] } {
  const lock = Bun.JSONC.parse(kit) as Lock;
  const known = ['lockfileVersion', 'configVersion', 'workspaces', 'packages'];
  const unknown = Object.keys(lock).filter((key) => !known.includes(key));
  if (unknown.length > 0) throw new Error(`bun.lock has a part this script does not know: ${unknown.join(', ')}`);

  const own = Object.keys(lock.workspaces).filter((path) => path === PORTAL || path.startsWith(`${PORTAL}/`));
  const workspaces = new Set<string>();
  const packages = new Set<string>();
  const visit = (key: string): void => {
    if (packages.has(key)) return;
    packages.add(key);
    const [id, , needs] = lock.packages[key] ?? [''];
    const workspace = /@workspace:(.*)$/.exec(id)?.[1];
    if (workspace !== undefined) workspaces.add(workspace);
    follow(key, (workspace === undefined ? needs : lock.workspaces[workspace]) as Needs | undefined);
  };
  const follow = (from: string, needs: Needs = {}): void => {
    const peers = Object.keys(needs.peerDependencies ?? {}).filter((name) => !needs.optionalPeers?.includes(name));
    for (const name of [
      ...Object.keys({ ...needs.dependencies, ...needs.devDependencies, ...needs.optionalDependencies }),
      ...peers,
    ]) {
      const key = resolve(lock.packages, from, name);
      if (key === undefined) throw new Error(`bun.lock has no ${name} for ${from}`);
      visit(key);
    }
  };
  for (const path of own) visit(lock.workspaces[path]?.name ?? '');

  const root = lock.workspaces[PORTAL]?.name;
  const nested = [...packages].find((key) => key.startsWith(`${root}/`));
  if (nested !== undefined) throw new Error(`the portal has a version of its own, which this script cannot move: ${nested}`);
  const moved = (path: string): string => (path === PORTAL ? '' : path.replace(`${PORTAL}/`, ''));
  const blocks = [...kit.matchAll(/^ {4}"([^"]*)": (\{\n(?:.*\n)*?) {4}\},\n/gm)]
    .filter(([, path = '']) => workspaces.has(path))
    .map(([, path = '', body = '']) => `    "${moved(path)}": ${body}    },\n`)
    // As Bun sorts them, the root first.
    .toSorted();
  const lines = [...kit.matchAll(/^ {4}"([^"]+)": \[.*\],\n/gm)]
    .filter(([, key = '']) => packages.has(key) && key !== root)
    .map(([line]) => line.replace(`@workspace:${PORTAL}/`, '@workspace:'));
  if (blocks.length !== workspaces.size || lines.length !== packages.size - 1)
    throw new Error('bun.lock is not laid out as this script reads it');
  return {
    text: `${kit.slice(0, kit.indexOf('  "workspaces": {\n'))}  "workspaces": {\n${blocks.join('')}  },\n  "packages": {\n${lines.join('\n')}  }\n}\n`,
    packages: [...workspaces].filter((path) => !own.includes(path)),
  };
}

/** The place `name` is found at from the package at `from`: its own, then each parent's, then the top. */
function resolve(packages: Lock['packages'], from: string, name: string): string | undefined {
  const parents = from.match(/(?:@[^/]+\/)?[^/]+/g) ?? [];
  for (let depth = parents.length; depth >= 0; depth -= 1) {
    const key = [...parents.slice(0, depth), name].join('/');
    if (key in packages) return key;
  }
  return undefined;
}

if (import.meta.main) {
  const [dir, ...rest] = process.argv.slice(2);
  if (dir === undefined || dir.startsWith('-') || rest.length > 0) {
    console.error('usage: bun scripts/portal-alone.ts <empty directory>');
    process.exit(2);
  }
  try {
    const commit = await writePortal(dir);
    console.log(`the portal at ${commit} lies in ${dir}`);
    for (const warning of await warnings(commit)) console.error(`note: ${warning}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
