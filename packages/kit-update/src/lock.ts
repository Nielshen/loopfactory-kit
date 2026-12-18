/**
 * `kit.lock`: what a copy of a kit template was made from. The format is
 * the one the loopfactory harness's `new-app` writes (its
 * `src/kit-template.ts`), plus one optional field:
 *
 * ```json
 * {
 *   "template": "portal",                         // the template's own app name
 *   "repository": "Nielshen/loopfactory-kit",     // the only repository a template comes from
 *   "path": "templates/portal",                   // the template's directory in it
 *   "version": "0.2.0",                           // the kit's release; `unreleased` until it tags one
 *   "commit": "<40 hex>",                         // the commit the copy is at
 *   "app": "acme-portal",                         // optional: the copy's name when it is not the template's
 *   "files": { "<path>": "<sha256 hex>" },        // each template file the copy holds, as the kit ships it
 *   "executable": ["test/smoke.sh"]               // optional: the files of `files` that are executable
 * }
 * ```
 *
 * `app` is the only addition: `new-app` renames the template's app name
 * in every file, and `lf-kit update` must rename the same way to rebuild
 * the base of its three-way merge. Without `app` the copy keeps the
 * template's name, or `--app` names it.
 */
import { createHash } from 'node:crypto';

export const LOCK_FILE = 'kit.lock';
/** The template's own part of `kit.lock` (name, repository, path, version); never copied. */
export const LOCK_TEMPLATE_FILE = 'kit.lock.template';
/** The template's protected core, one path per line; copied, and always protected itself. */
export const PROTECTED_FILE = 'PROTECTED';
/** The one repository a kit template is fetched from. */
export const KIT_REPOSITORY = 'Nielshen/loopfactory-kit';
/** The version of a template that has no `kit.lock.template` yet. */
export const UNRELEASED = 'unreleased';

export interface KitLock {
  readonly template: string;
  readonly repository: string;
  readonly path: string;
  readonly version: string;
  readonly commit: string;
  readonly app?: string;
  readonly files: Readonly<Record<string, string>>;
  readonly executable?: readonly string[];
}

/** `kit.lock.template`: the lock's fields a template knows about itself. */
export interface LockTemplate {
  readonly template: string;
  readonly repository: string;
  readonly path: string;
  readonly version: string;
}

const NAME = /^[a-z][a-z0-9-]*$/u;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
const VERSION = /^[\w.+-]{1,64}$/u;
const COMMIT = /^[0-9a-f]{40}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;

export function isCommit(value: string): boolean {
  return COMMIT.test(value);
}

export function isVersion(value: string): boolean {
  return VERSION.test(value);
}

export function isName(value: string): boolean {
  return NAME.test(value);
}

/**
 * Whether `path` is a relative path that stays below the directory it is
 * joined to: `/`-separated, no empty, `.` or `..` part, no backslash, no
 * control character, and no part that names git's own directory (in any
 * case, for case-insensitive file systems).
 */
export function isSafePath(path: string): boolean {
  if (path.length === 0 || path.length > 4096) return false;
  // oxlint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\\\u0000-\u001f\u007f]/u.test(path)) return false;
  return path
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git');
}

/** `path` without `.` or `..` parts, as `isSafePath` but for a template directory in the kit. */
function isTemplatePath(path: string): boolean {
  return isSafePath(path) && /^[\w.-]+(?:\/[\w.-]+)*$/u.test(path);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The lock in `text`, or a string that says what is wrong with it. */
export function parseLock(text: string): KitLock | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'kit.lock is not JSON';
  }
  if (!isRecord(value)) return 'kit.lock is not an object';
  const { template, version, commit, app, files, executable } = value;
  if (typeof template !== 'string' || !NAME.test(template)) return 'kit.lock: template is not a kebab-case name';
  const repository = value.repository ?? KIT_REPOSITORY;
  if (typeof repository !== 'string' || !REPOSITORY.test(repository))
    return 'kit.lock: repository is not owner/name';
  const path = value.path ?? `templates/${template}`;
  if (typeof path !== 'string' || !isTemplatePath(path)) return 'kit.lock: path is not a relative directory';
  if (typeof version !== 'string' || !VERSION.test(version)) return 'kit.lock: version is not a version';
  if (typeof commit !== 'string' || !COMMIT.test(commit)) return 'kit.lock: commit is not a full 40-hex commit';
  if (app !== undefined && (typeof app !== 'string' || !NAME.test(app)))
    return 'kit.lock: app is not a kebab-case name';
  if (!isRecord(files)) return 'kit.lock: files is not an object';
  const hashes: Record<string, string> = {};
  for (const [name, hash] of Object.entries(files)) {
    if (!isSafePath(name) || name === LOCK_FILE) return `kit.lock: ${JSON.stringify(name)} is not a path inside the copy`;
    if (typeof hash !== 'string' || !SHA256.test(hash)) return `kit.lock: the hash of ${name} is not a sha256`;
    hashes[name] = hash;
  }
  let listed: string[] | undefined;
  if (executable !== undefined) {
    if (!Array.isArray(executable) || !executable.every((name) => typeof name === 'string' && name in hashes))
      return 'kit.lock: executable lists a file that files does not';
    listed = executable as string[];
  }
  return {
    template,
    repository,
    path,
    version,
    commit,
    ...(app === undefined ? {} : { app }),
    files: hashes,
    ...(listed === undefined ? {} : { executable: listed }),
  };
}

/** `kit.lock`'s text: the harness's field order, sorted files, two-space JSON and a newline. */
export function formatLock(lock: KitLock): string {
  const files = Object.fromEntries(Object.entries(lock.files).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const executable = [...(lock.executable ?? [])].toSorted();
  return `${JSON.stringify(
    {
      template: lock.template,
      repository: lock.repository,
      path: lock.path,
      version: lock.version,
      commit: lock.commit,
      ...(lock.app === undefined || lock.app === lock.template ? {} : { app: lock.app }),
      files,
      ...(executable.length === 0 ? {} : { executable }),
    },
    undefined,
    2,
  )}\n`;
}

/** A `kit.lock.template`, or a string that says what is wrong with it. */
export function parseLockTemplate(text: string): LockTemplate | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return `${LOCK_TEMPLATE_FILE} is not JSON`;
  }
  if (!isRecord(value)) return `${LOCK_TEMPLATE_FILE} is not an object`;
  const { template, repository, path, version } = value;
  if (typeof template !== 'string' || !NAME.test(template)) return `${LOCK_TEMPLATE_FILE}: template is not a kebab-case name`;
  if (typeof repository !== 'string' || !REPOSITORY.test(repository))
    return `${LOCK_TEMPLATE_FILE}: repository is not owner/name`;
  if (typeof path !== 'string' || !isTemplatePath(path)) return `${LOCK_TEMPLATE_FILE}: path is not a relative directory`;
  if (typeof version !== 'string' || !VERSION.test(version)) return `${LOCK_TEMPLATE_FILE}: version is not a version`;
  return { template, repository, path, version };
}

/**
 * The entries of a `PROTECTED` file: one path per line, `#` starts a
 * comment, and a path that ends in `/` is a directory, protected with
 * everything below it. A string names the first bad line.
 */
export function parseProtected(text: string): string[] | string {
  const entries: string[] = [];
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.replace(/#.*$/u, '').trim();
    if (line === '') continue;
    const path = line.endsWith('/') ? line.slice(0, -1) : line;
    if (!isSafePath(path)) return `${PROTECTED_FILE}:${index + 1}: ${JSON.stringify(line)} is not a path inside the copy`;
    entries.push(line);
  }
  return entries;
}

/** Whether `path` is in the protected core of `entries`; `PROTECTED` itself always is. */
export function isProtected(path: string, entries: readonly string[]): boolean {
  if (path === PROTECTED_FILE) return true;
  return entries.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * How a copy was renamed. `one-pass` is the rule the harness's `new-app`
 * renames by since loopfactory-agents a2ed56a (`src/kit-lock.ts`,
 * `renamed`). `two-pass` is how `new-app` renamed before: the kebab name
 * first, then the snake name again, so a template name without a hyphen
 * was renamed twice (`portal` to `acme-portal` gave `acme-acme_portal`).
 * `lf-kit update` rebuilds its merge base the way the copy was made.
 */
export type RenameStyle = 'one-pass' | 'two-pass';

/**
 * `text` with the template's app name `from` replaced by the copy's `app`.
 *
 * `one-pass` reads each occurrence once, so a replacement that holds the
 * template's name (`portal` to `acme-portal` or `portal-admin`) is never
 * renamed again:
 *
 * - An occurrence counts only when no letter or digit touches it on
 *   either side. `portal-api`, `portal_domain` and `portal.example.com`
 *   are renamed; `portals`, `myportal` and `Portal` are not.
 * - A hyphenated name has two forms: the kebab one (`wasm-app`) takes the
 *   app's kebab name, the snake one (`wasm_app`) its snake name.
 * - A name without a hyphen has one form. It takes the app's snake name
 *   in a Rust identifier or path (an `_` touching it, or `::` before or
 *   after it) and before `.wasm`, and the kebab name everywhere else.
 *   Known gap, as in the harness: a bare Rust use (`mod portal;`,
 *   `let portal`) gets the kebab name, which does not compile.
 */
export function renamed(text: string, from: string, app: string, style: RenameStyle = 'one-pass'): string {
  if (from === app) return text;
  const fromSnake = from.replaceAll('-', '_');
  const appSnake = app.replaceAll('-', '_');
  if (style === 'two-pass') return text.replaceAll(from, app).replaceAll(fromSnake, appSnake);
  const forms = from === fromSnake ? [from] : [from, fromSnake];
  const occurrence = new RegExp(`(?<![\\p{L}\\p{N}])(?:${forms.map(literal).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
  return text.replace(occurrence, (found: string, at: number) => {
    if (from !== fromSnake) return found === from ? app : appSnake;
    return inRustPathOrWasm(text, at, at + found.length) ? appSnake : app;
  });
}

/** Whether the hyphen-free name at `start`..`end` of `text` is part of a snake identifier, a Rust path or a `.wasm` file name. */
function inRustPathOrWasm(text: string, start: number, end: number): boolean {
  if (text.endsWith('_', start) || text.endsWith('::', start)) return true;
  if (text.startsWith('_', end) || text.startsWith('::', end)) return true;
  return /^\.wasm(?![\p{L}\p{N}])/u.test(text.slice(end, end + 6));
}

function literal(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}
