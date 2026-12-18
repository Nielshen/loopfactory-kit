/**
 * A kit template at one commit: its files, its `kit.lock.template` and
 * the template's codemods. Read from git objects only, never from a
 * checkout, so nothing of the template is written to disk before it is
 * checked: a symbolic link, a submodule or a file that is not UTF-8 text
 * is refused, as the harness's `new-app` refuses them.
 *
 * A commit comes from a local clone of the kit (`--kit`, the rehearsal,
 * the tests) or is fetched from the kit's repository on GitHub under the
 * harness's rules (`fetchKit`).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isCommit,
  isSafePath,
  KIT_REPOSITORY,
  LOCK_FILE,
  LOCK_TEMPLATE_FILE,
  parseLockTemplate,
  PROTECTED_FILE,
  parseProtected,
  UNRELEASED,
} from './lock.ts';
import type { LockTemplate } from './lock.ts';

export interface TemplateFile {
  readonly text: string;
  readonly executable: boolean;
}

/**
 * A template's codemod (`codemods/<template>-<version>-<what>.json` in the
 * kit): data, never code. `renames` moves a template file, so the copy's
 * changes to it merge into the new path; `replacements` rewrites a literal
 * text in the copy's files below the given directories (a reference to a
 * renamed file, say) before the merge.
 */
export interface Codemod {
  readonly name: string;
  readonly template: string;
  readonly version: string;
  readonly renames: readonly { readonly from: string; readonly to: string }[];
  readonly replacements: readonly { readonly in: readonly string[]; readonly from: string; readonly to: string }[];
}

export interface Snapshot {
  readonly commit: string;
  readonly meta: LockTemplate;
  /** The template's files by template-relative path, without `kit.lock.template`. */
  readonly files: ReadonlyMap<string, TemplateFile>;
  /** The template's protected core, from its `PROTECTED`. */
  readonly protected: readonly string[];
  /** The kit's codemods for this template at this commit, by file name. */
  readonly codemods: ReadonlyMap<string, Codemod>;
}

/** How to reach a git repository: `-C <clone>` or `--git-dir <bare>`. */
export interface GitRepo {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The variables git gets from the caller, as in the harness's
 * `fetchKitTemplate`: what it needs to reach GitHub (a proxy, the CA
 * bundle) and to run. No `GIT_*`: `GIT_CONFIG_*`, `GIT_CONFIG_PARAMETERS`
 * or `GIT_DIR` could point git elsewhere.
 */
const PASSED_ENV = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'SYSTEMROOT',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
];

/** The environment git runs with: the allowlist above, and neither the user's nor the system's config. */
export function gitEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return {
    ...Object.fromEntries(
      PASSED_ENV.flatMap((name) => {
        const value = env[name];
        return value === undefined ? [] : [[name, value]];
      }),
    ),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
}

export interface Run {
  readonly code: number;
  readonly stdout: Uint8Array;
  readonly stderr: string;
}

/** Runs `cmd` without a shell. */
export async function run(
  cmd: readonly string[],
  options: { readonly cwd?: string; readonly env: Readonly<Record<string, string>>; readonly stdin?: Uint8Array },
): Promise<Run> {
  const proc = Bun.spawn([...cmd], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: { ...options.env },
    stdin: options.stdin === undefined ? 'ignore' : new Blob([new Uint8Array(options.stdin)]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout: new Uint8Array(stdout), stderr };
}

/** A local clone of the kit, read in place. */
export function localRepo(dir: string, env: Readonly<Record<string, string | undefined>>): GitRepo {
  return { args: ['-C', dir], env: gitEnv(env) };
}

/** The full commit `rev` names in `repo`, or a string that says why not. */
export async function resolveCommit(repo: GitRepo, rev: string): Promise<string> {
  if (rev.startsWith('-')) throw new Error(`${rev} is not a revision`);
  const result = await run(['git', ...repo.args, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`], {
    env: repo.env,
  });
  const commit = new TextDecoder().decode(result.stdout).trim();
  if (result.code !== 0 || !isCommit(commit)) throw new Error(`${rev} is not a commit here`);
  return commit;
}

/** Set to `1` to let a test fetch from the network. */
const NETWORK_GATE = 'LOOPFACTORY_NETWORK';

/**
 * A temporary bare repository holding `commits` of the kit, fetched from
 * GitHub; `dispose` removes it. The rules are the harness's:
 *
 * - the repository must be the kit's, fetched over https from GitHub;
 * - each commit must be a full 40-hex commit: git fetches that object,
 *   never a branch or a tag name, and the object must be there afterwards;
 * - git runs without the user's and the system's config, with only the
 *   variables of `PASSED_ENV`, only https, no redirect and no prompt;
 * - it fails closed: nothing is fetched unless the caller passes
 *   `network: true` (only the CLI does), and under `bun test` not unless
 *   `LOOPFACTORY_NETWORK=1`.
 */
export async function fetchKit(request: {
  readonly repository: string;
  readonly commits: readonly string[];
  readonly network: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<{ repo: GitRepo; dispose: () => Promise<void> } | string> {
  if (request.repository !== KIT_REPOSITORY)
    return `${request.repository} is not the kit's repository (${KIT_REPOSITORY}); a template is fetched from there only`;
  const bad = request.commits.find((commit) => !isCommit(commit));
  if (bad !== undefined) return `${bad} is not a full commit; a template is fetched at a pinned commit only`;
  if (!request.network) return 'the kit is fetched only when the caller allows the network';
  if (process.env.NODE_ENV === 'test' && process.env[NETWORK_GATE] !== '1')
    return `a test fetches from the network only with ${NETWORK_GATE}=1`;
  const dir = await mkdtemp(join(tmpdir(), 'lf-kit-fetch-'));
  const dispose = () => rm(dir, { recursive: true, force: true });
  const env = { ...gitEnv(request.env), GIT_ALLOW_PROTOCOL: 'https' };
  const repo: GitRepo = { args: ['--git-dir', dir], env };
  const git = ['git', '-c', 'protocol.allow=never', '-c', 'http.followRedirects=false'];
  const fetchInto = async (): Promise<string | undefined> => {
    const init = await run([...git, 'init', '-q', '--bare', dir], { env });
    if (init.code !== 0) return `git init failed: ${init.stderr.trim()}`;
    const url = `https://github.com/${request.repository}.git`;
    const unique = [...new Set(request.commits)];
    const fetched = await run([...git, '--git-dir', dir, 'fetch', '-q', '--no-tags', '--depth', '1', url, ...unique], {
      env,
    });
    if (fetched.code !== 0) return `git fetch failed: ${fetched.stderr.trim()}`;
    for (const commit of unique) {
      const there = await run(['git', '--git-dir', dir, 'cat-file', '-e', `${commit}^{commit}`], { env });
      if (there.code !== 0) return `the fetch did not bring the commit ${commit}`;
    }
    return undefined;
  };
  try {
    const problem = await fetchInto();
    if (problem === undefined) return { repo, dispose };
    await dispose();
    return problem;
  } catch (error) {
    await dispose();
    throw error;
  }
}

interface TreeEntry {
  readonly mode: string;
  readonly type: string;
  readonly oid: string;
  readonly path: string;
}

/** The entries below `paths` at `commit`, recursively. */
async function lsTree(repo: GitRepo, commit: string, paths: readonly string[]): Promise<TreeEntry[] | string> {
  const result = await run(['git', ...repo.args, 'ls-tree', '-r', '-z', '--full-tree', commit, '--', ...paths], {
    env: repo.env,
  });
  if (result.code !== 0) return `git ls-tree failed: ${result.stderr.trim()}`;
  const text = new TextDecoder().decode(result.stdout);
  const entries: TreeEntry[] = [];
  for (const record of text.split('\0')) {
    if (record === '') continue;
    const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t(.+)$/su.exec(record);
    if (match === null) return `git ls-tree printed ${JSON.stringify(record)}`;
    const [, mode = '', type = '', oid = '', path = ''] = match;
    entries.push({ mode, type, oid, path });
  }
  return entries;
}

/** The contents of `oids`, in order, through one `git cat-file --batch`. */
async function catFiles(repo: GitRepo, oids: readonly string[]): Promise<Uint8Array[] | string> {
  if (oids.length === 0) return [];
  const result = await run(['git', ...repo.args, 'cat-file', '--batch'], {
    env: repo.env,
    stdin: new TextEncoder().encode(`${oids.join('\n')}\n`),
  });
  if (result.code !== 0) return `git cat-file failed: ${result.stderr.trim()}`;
  const out = result.stdout;
  const blobs: Uint8Array[] = [];
  let at = 0;
  for (const oid of oids) {
    const end = out.indexOf(0x0a, at);
    if (end < 0) return 'git cat-file ended early';
    const header = new TextDecoder().decode(out.subarray(at, end));
    const match = /^([0-9a-f]+) blob (\d+)$/u.exec(header);
    if (match === null || match[1] !== oid) return `git cat-file printed ${JSON.stringify(header)} for ${oid}`;
    const size = Number(match[2]);
    blobs.push(out.subarray(end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  return blobs;
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * The template at `path` of the kit at `commit`, and the kit's codemods for
 * `template` there; a string says why not.
 */
export async function readSnapshot(
  repo: GitRepo,
  request: { readonly commit: string; readonly path: string; readonly template: string },
): Promise<Snapshot | string> {
  const { commit, path, template } = request;
  if (!isCommit(commit)) return `${commit} is not a full commit`;
  const entries = await lsTree(repo, commit, [path, 'codemods']);
  if (typeof entries === 'string') return entries;
  const prefix = `${path}/`;
  const ours = entries.filter((entry) => entry.path.startsWith(prefix));
  if (ours.length === 0) return `the kit has no ${path} at ${commit}`;
  const mods = entries.filter((entry) => /^codemods\/[^/]+\.json$/u.test(entry.path));
  for (const entry of ours) {
    const name = entry.path.slice(prefix.length);
    if (entry.mode === '120000') return `${name} is a symbolic link; a template holds regular files only`;
    if (entry.type !== 'blob') return `${name} is a ${entry.type}; a template holds regular files only`;
    if (!isSafePath(name) || name === LOCK_FILE) return `${JSON.stringify(name)} is not a path a copy can hold`;
  }
  const blobs = await catFiles(repo, [...ours, ...mods].map((entry) => entry.oid));
  if (typeof blobs === 'string') return blobs;
  const files = new Map<string, TemplateFile>();
  let meta: LockTemplate = { template, repository: KIT_REPOSITORY, path, version: UNRELEASED };
  for (const [index, entry] of ours.entries()) {
    const name = entry.path.slice(prefix.length);
    let text: string;
    try {
      text = decoder.decode(blobs[index]);
    } catch {
      return `${name} is not UTF-8 text; a template holds text files only`;
    }
    if (name === LOCK_TEMPLATE_FILE) {
      const parsed = parseLockTemplate(text);
      if (typeof parsed === 'string') return parsed;
      meta = parsed;
      continue;
    }
    files.set(name, { text, executable: entry.mode === '100755' });
  }
  if (meta.template !== template || meta.path !== path)
    return `${LOCK_TEMPLATE_FILE} at ${commit} describes ${meta.template} in ${meta.path}, not ${template} in ${path}`;
  const listed = files.get(PROTECTED_FILE);
  const protectedCore = listed === undefined ? [] : parseProtected(listed.text);
  if (typeof protectedCore === 'string') return protectedCore;
  const codemods = new Map<string, Codemod>();
  for (const [offset, entry] of mods.entries()) {
    const name = entry.path.slice('codemods/'.length);
    // `<template>-<version>-…`: a template whose name extends this one's (`portal-admin`) is not this one's.
    if (!name.startsWith(`${template}-`) || !/^\d/u.test(name.slice(template.length + 1))) continue;
    const blob = blobs[ours.length + offset];
    const parsed = parseCodemod(name, blob === undefined ? '' : new TextDecoder().decode(blob), template);
    if (parsed === undefined) continue;
    if (typeof parsed === 'string') return parsed;
    codemods.set(name, parsed);
  }
  return { commit, meta, files, protected: protectedCore, codemods };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A template codemod's JSON, undefined when it is another template's, or a string that says what is wrong with it. */
export function parseCodemod(name: string, text: string, template: string): Codemod | string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return `codemods/${name} is not JSON`;
  }
  const bad = (what: string) => `codemods/${name}: ${what}`;
  if (!isRecord(value)) return bad('not an object');
  if (typeof value.template !== 'string') return bad('template is not a string');
  if (value.template !== template) return undefined;
  if (typeof value.version !== 'string') return bad('version is not a string');
  const renames = value.renames ?? [];
  const replacements = value.replacements ?? [];
  if (!Array.isArray(renames) || !Array.isArray(replacements)) return bad('renames and replacements are lists');
  const moves: { from: string; to: string }[] = [];
  for (const rename of renames as unknown[]) {
    if (!isRecord(rename) || typeof rename.from !== 'string' || typeof rename.to !== 'string')
      return bad('a rename is not {from, to}');
    if (!isSafePath(rename.from) || !isSafePath(rename.to) || rename.from === rename.to)
      return bad(`the rename ${JSON.stringify(rename.from)} to ${JSON.stringify(rename.to)} is not a move inside the copy`);
    moves.push({ from: rename.from, to: rename.to });
  }
  const rewrites: { in: string[]; from: string; to: string }[] = [];
  for (const replacement of replacements as unknown[]) {
    if (
      !isRecord(replacement) ||
      !Array.isArray(replacement.in) ||
      typeof replacement.from !== 'string' ||
      typeof replacement.to !== 'string' ||
      replacement.from === ''
    )
      return bad('a replacement is not {in: [dirs], from, to} with a text to replace');
    const dirs = replacement.in as unknown[];
    if (!dirs.every((dir): dir is string => typeof dir === 'string' && isSafePath(dir.replace(/\/$/u, ''))))
      return bad('a replacement names a directory outside the copy');
    rewrites.push({ in: dirs, from: replacement.from, to: replacement.to });
  }
  return { name, template, version: value.version, renames: moves, replacements: rewrites };
}
