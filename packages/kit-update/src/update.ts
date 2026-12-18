/**
 * `lf-kit update`: brings a copy of a kit template to a newer version of
 * the template (the console plan, section 7.3).
 *
 * Per file, three ways, with `git merge-file`: the template at the copy's
 * locked commit is the base, the template at the new commit is theirs and
 * the copy is ours, each with the template's app name renamed to the
 * copy's as `new-app` renamed it. A clean merge is written; a conflict is
 * written with git's markers (diff3 style, so the base is shown) and
 * listed. The protected core (the new template's `PROTECTED`) is replaced
 * whole. A codemod of the new version moves a renamed file first, so the
 * copy's changes to it merge into its new path. `kit.lock` is rewritten
 * for the new version, also when conflicts are left: they are the update
 * pull request's to resolve.
 *
 * Every path is checked before anything is written (`fs.ts`); git runs
 * without a shell, without the caller's `GIT_*` variables and without the
 * user's or the system's config.
 */
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CopyError, inside, readCopyFile, walkCopy } from './fs.ts';
import {
  formatLock,
  isCommit,
  isName,
  isProtected,
  isVersion,
  LOCK_FILE,
  parseLock,
  renamed,
  sha256,
} from './lock.ts';
import type { KitLock, RenameStyle } from './lock.ts';
import { fetchKit, gitEnv, localRepo, readSnapshot, run } from './source.ts';
import type { Codemod, GitRepo, Snapshot } from './source.ts';

export type Action =
  /** new in the template, written */
  | 'added'
  /** unchanged in the copy, the template's new version written */
  | 'updated'
  /** changed on both sides, merged cleanly */
  | 'merged'
  /** protected: the template's version written over the copy's */
  | 'replaced'
  /** removed in the template and unchanged in the copy: removed */
  | 'removed'
  /** changed in the copy only, or not part of the copy: left as it is */
  | 'kept'
  /** left for a person or an agent: markers in the file, or a removal on one side */
  | 'conflict';

export interface FileOutcome {
  readonly path: string;
  readonly action: Action;
  readonly note?: string;
}

export interface UpdateResult {
  /** Every file whose outcome is not "the same on all sides". */
  readonly outcomes: readonly FileOutcome[];
  readonly conflicts: readonly string[];
  readonly lock: KitLock;
  readonly notes: readonly string[];
}

/** `executable` undefined: the file keeps the mode it has. */
type Write = { readonly kind: 'write'; readonly text: string; readonly executable?: boolean } | { readonly kind: 'delete' };

/** The copy in `dir` brought from its locked commit (`base`) to `next`; a string says why not, and then nothing was written. */
export async function updateCopy(request: {
  readonly dir: string;
  readonly base: Snapshot;
  readonly next: Snapshot;
  readonly app?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<UpdateResult | string> {
  try {
    return await updateIn(request);
  } catch (error) {
    if (error instanceof CopyError) return error.message;
    throw error;
  }
}

async function updateIn(request: Parameters<typeof updateCopy>[0]): Promise<UpdateResult | string> {
  const { base, next } = request;
  const root = await realpath(request.dir);
  const lockText = await readCopyFile(root, LOCK_FILE);
  if (lockText === undefined) return `${LOCK_FILE} is missing: this is not a copy of a kit template`;
  const lock = parseLock(lockText);
  if (typeof lock === 'string') return lock;
  if (base.commit !== lock.commit) return `the base is ${base.commit}, but ${LOCK_FILE} names ${lock.commit}`;
  if (next.meta.template !== lock.template) return `the new version is of ${next.meta.template}, not ${lock.template}`;
  const app = request.app ?? lock.app ?? lock.template;
  if (!isName(app)) return `${app} is not a kebab-case app name`;
  const notes: string[] = [];

  // The base must give the files the lock lists, or the app name or the commit is wrong.
  // The copy was renamed in one pass, or in the harness's two.
  const comparable = Object.keys(lock.files).filter((path) => base.files.has(path));
  const snake = lock.template.replaceAll('-', '_');
  const named = comparable.filter((path) => {
    const text = base.files.get(path)?.text ?? '';
    return text.includes(lock.template) || text.includes(snake);
  });
  const fits = (style: RenameStyle) => {
    const matching = comparable.filter(
      (path) => sha256(renamed(base.files.get(path)?.text ?? '', lock.template, app, style)) === lock.files[path],
    );
    const ok = matching.length > 0 && (named.length === 0 || named.some((path) => matching.includes(path)));
    return ok ? matching : undefined;
  };
  // The style that rebuilds more of the locked files; a tie is the harness's rule now. For a
  // hyphen-free app name the two differ only in a word that holds the name (`portals`).
  const onePass = fits('one-pass');
  const twoPass = fits('two-pass');
  const style: RenameStyle =
    twoPass !== undefined && (onePass === undefined || twoPass.length > onePass.length) ? 'two-pass' : 'one-pass';
  const matching = style === 'two-pass' ? twoPass : onePass;
  if (matching === undefined)
    return `the template at ${lock.commit} with the app name ${app} gives none of the files ${LOCK_FILE} lists; is the app name right (--app)?`;
  if (style === 'two-pass') notes.push(`the copy was renamed as the harness's new-app renames (two passes); the update renames the same way`);
  const own = (text: string) => renamed(text, lock.template, app, style);
  if (matching.length < comparable.length)
    notes.push(
      `${comparable.length - matching.length} of ${comparable.length} locked files differ from the template at the locked commit (formatted after the copy?); their hash in ${LOCK_FILE} counts as unchanged`,
    );

  // The codemods the new version brings: in its kit, not in the base's.
  const codemods = [...next.codemods.values()]
    .filter((codemod) => !base.codemods.has(codemod.name))
    .toSorted((a, b) => a.version.localeCompare(b.version, 'en', { numeric: true }) || (a.name < b.name ? -1 : 1));
  const moves = new Map<string, string>();
  for (const codemod of codemods) {
    for (const { from, to } of codemod.renames) {
      if (
        !base.files.has(from) ||
        next.files.has(from) ||
        !next.files.has(to) ||
        base.files.has(to) ||
        moves.has(to) ||
        [...moves.values()].includes(from)
      )
        return `codemods/${codemod.name}: ${from} to ${to} is not a rename between ${base.commit} and ${next.commit}`;
      moves.set(to, from);
    }
  }
  const ours = await replaced(root, codemods, notes);

  const writes = new Map<string, Write>();
  const outcomes: FileOutcome[] = [];
  const held = new Set<string>();
  const moved = new Set(moves.values());
  const paths = new Set([...[...base.files.keys()].filter((path) => !moved.has(path)), ...next.files.keys()]);
  const labels = {
    ours: 'this copy',
    base: `kit ${lock.version} (${lock.commit.slice(0, 12)})`,
    theirs: `kit ${next.meta.version} (${next.commit.slice(0, 12)})`,
  };

  for (const path of [...paths].toSorted()) {
    const from = moves.get(path) ?? path;
    const baseFile = base.files.get(from);
    const nextFile = next.files.get(path);
    const b = baseFile === undefined ? undefined : own(baseFile.text);
    const t = nextFile === undefined ? undefined : own(nextFile.text);
    const original = await readCopyFile(root, from);
    const c = ours.get(from) ?? original;
    const locked = lock.files[from];
    const pristine = original !== undefined && (original === b || (locked !== undefined && sha256(original) === locked));
    const executable = nextFile?.executable ?? false;
    const shielded = isProtected(path, next.protected) || (nextFile === undefined && isProtected(from, base.protected));
    const outcome = (action: Action, note?: string) => outcomes.push({ path, action, ...(note === undefined ? {} : { note }) });
    // The template's mode when the file is new here or the kit changed its mode; else the copy's own.
    const modeChanged = from !== path || original === undefined || baseFile?.executable !== nextFile?.executable;
    const write = (text: string) => {
      writes.set(path, { kind: 'write', text, ...(modeChanged ? { executable } : {}) });
      if (from !== path) writes.set(from, { kind: 'delete' });
    };
    if (from !== path && (await readCopyFile(root, path)) !== undefined) {
      outcome('conflict', `the kit moves ${from} here, and this copy already has a file here`);
      held.add(path);
      continue;
    }

    if (t === undefined) {
      // Removed in the template.
      if (c === undefined) continue;
      if (pristine || shielded) {
        writes.set(path, { kind: 'delete' });
        outcome('removed', pristine ? undefined : 'protected: removed with the kit, this copy changed it');
      } else {
        if (c !== original) writes.set(path, { kind: 'write', text: c });
        if (locked === undefined) outcome('kept', 'not copied from the kit as it was; the kit removed its version');
        else outcome('conflict', 'the kit removed it and this copy changed it: keep it or remove it');
      }
      continue;
    }
    if (c === undefined) {
      if (b === undefined || shielded) {
        write(t);
        outcome('added', b === undefined ? undefined : 'protected: restored');
        held.add(path);
      } else if (locked === undefined || t === b) {
        // Not part of the copy, or removed here and unchanged in the kit: stays away.
      } else outcome('conflict', 'this copy removed it and the kit changed it: take it back or leave it out');
      continue;
    }
    held.add(path);
    if (c === t) {
      if (from !== path || c !== original) {
        write(t);
        outcome('updated', from === path ? 'by a codemod' : `moved from ${from}`);
      }
      continue;
    }
    if (shielded) {
      write(t);
      outcome('replaced', 'protected core: this copy changed it, the kit version replaces it');
    } else if (pristine) {
      write(t);
      outcome('updated', from === path ? undefined : `moved from ${from}`);
    } else if (t === b && from === path) {
      if (c !== original) write(c);
      else if (baseFile?.executable !== nextFile?.executable) writes.set(path, { kind: 'write', text: c, executable });
      outcome('kept');
    } else {
      const merged = await mergeFile({ ours: c, base: b ?? '', theirs: t, labels, env: request.env });
      if (typeof merged === 'string') return `${path}: ${merged}`;
      write(merged.text);
      const moveNote = from === path ? '' : `moved from ${from}; `;
      if (merged.conflicts === 0) outcome('merged', moveNote === '' ? undefined : `moved from ${from}`);
      else
        outcome(
          'conflict',
          `${moveNote}${merged.conflicts} conflict${merged.conflicts === 1 ? '' : 's'} marked${b === undefined ? ' (added on both sides)' : ''}`,
        );
    }
  }
  // The codemods' rewrites of the copy's own files.
  for (const [path, text] of ours) {
    if (!writes.has(path) && !paths.has(path) && !moved.has(path)) {
      writes.set(path, { kind: 'write', text });
      outcomes.push({ path, action: 'merged', note: 'rewritten by a codemod' });
    }
  }

  const files: Record<string, string> = {};
  const executable: string[] = [];
  for (const [path, file] of next.files) {
    if (!held.has(path)) continue;
    const from = moves.get(path) ?? path;
    // A file the copy did not take from the kit as it was stays out, unless it is protected.
    if (lock.files[from] === undefined && base.files.has(from) && !isProtected(path, next.protected)) continue;
    files[path] = sha256(own(file.text));
    if (file.executable) executable.push(path);
  }
  const nextLock: KitLock = {
    template: lock.template,
    repository: lock.repository,
    path: lock.path,
    version: next.meta.version,
    commit: next.commit,
    ...(app === lock.template ? {} : { app }),
    files,
    ...(executable.length === 0 ? {} : { executable }),
  };

  // Every path is checked before the first write.
  const targets = new Map<string, string>();
  for (const path of [...writes.keys(), LOCK_FILE]) targets.set(path, await inside(root, path));
  for (const [path, change] of writes) {
    const target = targets.get(path) ?? '';
    if (change.kind === 'delete') {
      await rm(target, { force: true });
      await pruneEmpty(root, dirname(path));
      continue;
    }
    await mkdirInside(root, dirname(path));
    await writeFile(target, change.text);
    if (change.executable !== undefined) await chmod(target, change.executable ? 0o755 : 0o644);
  }
  await writeFile(targets.get(LOCK_FILE) ?? '', formatLock(nextLock));
  const conflicts = outcomes.filter((o) => o.action === 'conflict').map((o) => o.path);
  return { outcomes, conflicts, lock: nextLock, notes };
}

/** The copy's files the codemods' replacements change, with their new text. */
async function replaced(root: string, codemods: readonly Codemod[], notes: string[]): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  for (const codemod of codemods) {
    for (const replacement of codemod.replacements) {
      for (const dir of replacement.in) {
        for (const path of await walkCopy(root, dir.replace(/\/$/u, ''))) {
          let text: string | undefined;
          try {
            text = texts.get(path) ?? (await readCopyFile(root, path));
          } catch (error) {
            if (!(error instanceof CopyError)) throw error;
            notes.push(`codemods/${codemod.name}: ${error.message}; left as it is`);
            continue;
          }
          if (text === undefined || !text.includes(replacement.from)) continue;
          texts.set(path, text.replaceAll(replacement.from, replacement.to));
        }
      }
    }
  }
  return texts;
}

/** `dir` of the copy and its parents, created; each part checked not to be a symbolic link. */
async function mkdirInside(root: string, dir: string): Promise<void> {
  if (dir === '.' || dir === '') return;
  await inside(root, dir, 'directory');
  await mkdir(join(root, dir), { recursive: true });
}

/** Removes `dir` of the copy and its parents while they are empty. */
async function pruneEmpty(root: string, dir: string): Promise<void> {
  let at = dir;
  while (at !== '.' && at !== '') {
    const path = join(root, at);
    const left = await readdir(path).catch(() => undefined);
    if (left === undefined || left.length > 0) return;
    await rmdir(path).catch(() => undefined);
    at = dirname(at);
  }
}

/** `git merge-file` of the three texts: the merged text and how many conflicts it marks, or a string for git's failure. */
export async function mergeFile(request: {
  readonly ours: string;
  readonly base: string;
  readonly theirs: string;
  readonly labels: { readonly ours: string; readonly base: string; readonly theirs: string };
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<{ text: string; conflicts: number } | string> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-kit-merge-'));
  try {
    const [ours, base, theirs] = ['ours', 'base', 'theirs'].map((name) => join(dir, name)) as [string, string, string];
    await writeFile(ours, request.ours, { mode: 0o600 });
    await writeFile(base, request.base, { mode: 0o600 });
    await writeFile(theirs, request.theirs, { mode: 0o600 });
    const { labels } = request;
    const result = await run(
      ['git', 'merge-file', '-p', '--diff3', '-L', labels.ours, '-L', labels.base, '-L', labels.theirs, ours, base, theirs],
      // Outside any repository, so no repository's config applies.
      { cwd: dir, env: { ...gitEnv(request.env), GIT_CEILING_DIRECTORIES: dirname(dir) } },
    );
    if (result.code < 0 || result.code > 127) return `git merge-file failed: ${result.stderr.trim()}`;
    return { text: new TextDecoder().decode(result.stdout), conflicts: result.code };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * A copy of the template `snapshot` in `dir`, renamed to `app`, with its
 * `kit.lock`: what `new-app` makes, without the shape's configuration.
 * The rehearsal and the tests start from it.
 */
export async function createCopy(request: {
  readonly dir: string;
  readonly snapshot: Snapshot;
  readonly app?: string;
  /** The tests make a copy as the harness renames one. */
  readonly style?: RenameStyle;
}): Promise<KitLock> {
  const { snapshot } = request;
  const app = request.app ?? snapshot.meta.template;
  await mkdir(request.dir, { recursive: true });
  const root = await realpath(request.dir);
  if ((await readdir(root)).length > 0) throw new CopyError(`${request.dir} is not empty`);
  const files: Record<string, string> = {};
  const executable: string[] = [];
  for (const [path, file] of snapshot.files) {
    const text = renamed(file.text, snapshot.meta.template, app, request.style);
    const target = await inside(root, path);
    await mkdirInside(root, dirname(path));
    await writeFile(target, text, { mode: file.executable ? 0o755 : 0o644 });
    files[path] = sha256(text);
    if (file.executable) executable.push(path);
  }
  const lock: KitLock = {
    ...snapshot.meta,
    commit: snapshot.commit,
    ...(app === snapshot.meta.template ? {} : { app }),
    files,
    ...(executable.length === 0 ? {} : { executable }),
  };
  await writeFile(join(root, LOCK_FILE), formatLock(lock));
  return lock;
}

/**
 * `lf-kit update`: reads the copy's `kit.lock`, takes the template at the
 * locked commit and at `commit`, which must be the kit's version `to`, from
 * a local clone of the kit (`kit`) or from GitHub, and updates the copy.
 */
export async function runUpdate(request: {
  readonly dir: string;
  readonly to: string;
  readonly commit: string;
  readonly app?: string;
  readonly kit?: string;
  readonly network: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<UpdateResult | string> {
  if (!isVersion(request.to)) return `${request.to} is not a version`;
  if (!isCommit(request.commit)) return `${request.commit} is not a full 40-hex commit; lf-kit updates to a pinned commit only`;
  let lock: KitLock | string;
  try {
    const text = await readCopyFile(await realpath(request.dir), LOCK_FILE);
    lock = text === undefined ? `${LOCK_FILE} is missing: this is not a copy of a kit template` : parseLock(text);
  } catch (error) {
    if (error instanceof CopyError) return error.message;
    throw error;
  }
  if (typeof lock === 'string') return lock;
  let repo: GitRepo;
  let dispose = async () => {};
  if (request.kit === undefined) {
    const fetched = await fetchKit({
      repository: lock.repository,
      commits: [lock.commit, request.commit],
      network: request.network,
      env: request.env,
    });
    if (typeof fetched === 'string') return fetched;
    ({ repo, dispose } = fetched);
  } else repo = localRepo(request.kit, request.env);
  try {
    const base = await readSnapshot(repo, { commit: lock.commit, path: lock.path, template: lock.template });
    if (typeof base === 'string') return `the locked version: ${base}`;
    const next = await readSnapshot(repo, { commit: request.commit, path: lock.path, template: lock.template });
    if (typeof next === 'string') return `the new version: ${next}`;
    if (next.meta.version !== request.to)
      return `the kit at ${request.commit} is ${lock.template} ${next.meta.version}, not ${request.to}`;
    return await updateCopy({
      dir: request.dir,
      base,
      next,
      env: request.env,
      ...(request.app === undefined ? {} : { app: request.app }),
    });
  } finally {
    await dispose();
  }
}
