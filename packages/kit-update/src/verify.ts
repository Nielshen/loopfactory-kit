/**
 * `lf-kit verify`: the copy's protected core is the kit's (the console
 * plan, section 5.6). Each file the copy's `PROTECTED` names must have the
 * hash `kit.lock` records for it, and a protected directory may hold no
 * file the lock does not list. `PROTECTED` is itself protected, so the
 * list cannot shrink unnoticed while `kit.lock` stands.
 *
 * It reads only the copy: it shows a local change, it does not prove that
 * `kit.lock` is the kit's. The platform pipeline compares `kit.lock` with
 * the kit at its commit for that.
 */
import { realpath } from 'node:fs/promises';
import { CopyError, readCopyFile, walkCopy } from './fs.ts';
import { LOCK_FILE, parseLock, parseProtected, PROTECTED_FILE, sha256 } from './lock.ts';

export interface VerifyResult {
  readonly ok: boolean;
  /** One line per protected file that differs, is missing or was added. */
  readonly problems: readonly string[];
  /** The protected files checked. */
  readonly checked: number;
}

export async function verifyCopy(dir: string): Promise<VerifyResult | string> {
  try {
    return await verifyIn(await realpath(dir));
  } catch (error) {
    if (error instanceof CopyError) return error.message;
    throw error;
  }
}

async function verifyIn(root: string): Promise<VerifyResult | string> {
  const lockText = await readCopyFile(root, LOCK_FILE);
  if (lockText === undefined) return `${LOCK_FILE} is missing: this is not a copy of a kit template`;
  const lock = parseLock(lockText);
  if (typeof lock === 'string') return lock;
  const problems: string[] = [];
  const listed = await readCopyFile(root, PROTECTED_FILE);
  const lockedList = lock.files[PROTECTED_FILE];
  if (listed === undefined) {
    if (lockedList !== undefined) problems.push(`${PROTECTED_FILE}: removed; ${LOCK_FILE} lists it`);
    return { ok: problems.length === 0, problems, checked: 0 };
  }
  if (lockedList === undefined) problems.push(`${PROTECTED_FILE}: not in ${LOCK_FILE}, so the list itself is not the kit's`);
  else if (sha256(listed) !== lockedList) problems.push(`${PROTECTED_FILE}: differs from the kit's`);
  const entries = parseProtected(listed);
  if (typeof entries === 'string') return entries;

  const files = new Set<string>([PROTECTED_FILE]);
  for (const entry of entries) {
    if (!entry.endsWith('/')) {
      files.add(entry);
      continue;
    }
    const under = Object.keys(lock.files).filter((path) => path.startsWith(entry));
    if (under.length === 0) problems.push(`${entry}: protected, but ${LOCK_FILE} lists no file in it`);
    for (const path of under) files.add(path);
    const others: string[] = [];
    for (const path of await walkCopy(root, entry.slice(0, -1), others))
      if (lock.files[path] === undefined) problems.push(`${path}: added inside the protected core`);
    for (const path of others) problems.push(`${path}: not a regular file, inside the protected core`);
  }
  for (const path of [...files].toSorted()) {
    if (path === PROTECTED_FILE) continue;
    const hash = lock.files[path];
    const text = await readCopyFile(root, path);
    if (hash === undefined) problems.push(`${path}: protected, but not in ${LOCK_FILE}`);
    else if (text === undefined) problems.push(`${path}: removed from the protected core`);
    else if (sha256(text) !== hash) problems.push(`${path}: differs from the kit's`);
  }
  return { ok: problems.length === 0, problems: problems.toSorted(), checked: files.size };
}
