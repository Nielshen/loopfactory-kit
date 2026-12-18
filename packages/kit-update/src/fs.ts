/**
 * The copy's files, reached only below its root: a path from `kit.lock`, a
 * template or a codemod is checked with `isSafePath`, and no part of the
 * way to it, nor the file itself, may be a symbolic link. The checks run
 * before anything is written.
 */
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isSafePath } from './lock.ts';

export class CopyError extends Error {}

/** The absolute path of `path` below `root`; throws a `CopyError` for a path that could leave it. */
export async function inside(root: string, path: string, kind: 'file' | 'directory' = 'file'): Promise<string> {
  if (!isSafePath(path)) throw new CopyError(`${JSON.stringify(path)} is not a path inside the copy`);
  const parts = path.split('/');
  let at = root;
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const stat = await lstat(at).catch(() => undefined);
    if (stat === undefined) break;
    const shown = parts.slice(0, index + 1).join('/');
    if (stat.isSymbolicLink()) throw new CopyError(`${shown} is a symbolic link; lf-kit does not follow one`);
    if (index < parts.length - 1 && !stat.isDirectory()) throw new CopyError(`${shown} is not a directory`);
    if (index === parts.length - 1 && (kind === 'file' ? !stat.isFile() : !stat.isDirectory()))
      throw new CopyError(`${shown} is not a ${kind === 'file' ? 'regular file' : 'directory'}`);
  }
  return join(root, path);
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The copy's file at `path` as text, or undefined when there is none. */
export async function readCopyFile(root: string, path: string): Promise<string | undefined> {
  const file = await inside(root, path);
  const data = await readFile(file).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (data === undefined) return undefined;
  try {
    return decoder.decode(data);
  } catch {
    throw new CopyError(`${path} is not UTF-8 text`);
  }
}

/** Directories a walk of the copy never enters: installs, build output and git's own. */
const SKIPPED = new Set(['.git', 'node_modules', 'target', 'dist', 'dist-demo', 'artifacts']);

/**
 * The regular files below `dir` of the copy, as copy-relative paths.
 * Symbolic links and other entries are left out, and listed in `others`
 * when the caller passes it.
 */
export async function walkCopy(root: string, dir: string, others?: string[]): Promise<string[]> {
  const start = await inside(root, dir, 'directory');
  if ((await lstat(start).catch(() => undefined)) === undefined) return [];
  const found: string[] = [];
  const visit = async (rel: string): Promise<void> => {
    for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory() && !SKIPPED.has(entry.name)) await visit(path);
      else if (entry.isFile()) found.push(path);
      else if (!entry.isDirectory()) others?.push(path);
    }
  };
  await visit(dir);
  return found.toSorted();
}
