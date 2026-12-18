import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureCopy, fixtureKit, git } from './fixture.ts';
import type { FixtureKit } from './fixture.ts';
import { parseLock, sha256 } from './lock.ts';
import { localRepo, readSnapshot } from './source.ts';
import { createCopy, updateCopy } from './update.ts';
import type { UpdateResult } from './update.ts';
import { verifyCopy } from './verify.ts';

let kit: FixtureKit;
const cleanups: (() => Promise<void>)[] = [];

beforeAll(async () => {
  kit = await fixtureKit();
});
afterAll(async () => {
  await kit.dispose();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function copy(app?: string): Promise<string> {
  const made = await fixtureCopy(kit, app);
  cleanups.push(made.dispose);
  return made.dir;
}

const read = (dir: string, path: string) => readFile(join(dir, path), 'utf8');
const exists = (dir: string, path: string) =>
  readFile(join(dir, path)).then(
    () => true,
    () => false,
  );

async function update(dir: string, app?: string): Promise<UpdateResult> {
  const result = await updateCopy({
    dir,
    base: kit.base,
    next: kit.update,
    env: process.env,
    ...(app === undefined ? {} : { app }),
  });
  if (typeof result === 'string') throw new Error(result);
  return result;
}

const actionOf = (result: UpdateResult, path: string) => result.outcomes.find((o) => o.path === path)?.action;

test('a clean merge: a change on each side of a file is merged', async () => {
  const dir = await copy();
  await writeFile(join(dir, 'README.md'), '# demo\n\nThe demo app, made ours.\n\nVersion one of the kit.\n');
  const result = await update(dir);
  expect(actionOf(result, 'README.md')).toBe('merged');
  expect(await read(dir, 'README.md')).toBe('# demo\n\nThe demo app, made ours.\n\nVersion two of the kit.\n');
  expect(result.conflicts).toEqual([]);
});

test('a conflict: the same line changed on both sides is left marked, with the base, and the lock moves on', async () => {
  const dir = await copy();
  await writeFile(join(dir, 'settings.txt'), 'colour = red\nsize = 10\nname = demo\n');
  const result = await update(dir);
  expect(result.conflicts).toEqual(['settings.txt']);
  const text = await read(dir, 'settings.txt');
  expect(text).toContain('<<<<<<< this copy\ncolour = red\n');
  expect(text).toContain(`||||||| kit 0.1.0 (${kit.old.slice(0, 12)})\ncolour = blue\n`);
  expect(text).toContain(`=======\ncolour = green\n>>>>>>> kit 0.2.0 (${kit.next.slice(0, 12)})\n`);
  const lock = parseLock(await read(dir, 'kit.lock'));
  if (typeof lock === 'string') throw new Error(lock);
  expect(lock.version).toBe('0.2.0');
  expect(lock.commit).toBe(kit.next);
  expect(lock.files['settings.txt']).toBe(sha256('colour = green\nsize = 10\nname = demo\n'));
});

test('a deleted file: removed when the copy left it alone', async () => {
  const dir = await copy();
  const result = await update(dir);
  expect(actionOf(result, 'legacy.txt')).toBe('removed');
  expect(await exists(dir, 'legacy.txt')).toBe(false);
});

test('a deleted file: kept and listed as a conflict when the copy changed it', async () => {
  const dir = await copy();
  await writeFile(join(dir, 'legacy.txt'), 'an old file we still need\n');
  const result = await update(dir);
  expect(result.conflicts).toEqual(['legacy.txt']);
  expect(await read(dir, 'legacy.txt')).toBe('an old file we still need\n');
  expect(result.lock.files['legacy.txt']).toBeUndefined();
});

test("a renamed file with a codemod: the copy's change moves along, references are rewritten, an old codemod does not run again", async () => {
  const dir = await copy();
  await writeFile(join(dir, 'src/widgets.txt'), 'widgets of demo\none\ntwo, our way\nthree\n');
  await writeFile(join(dir, 'src/mine.txt'), 'our page; see src/widgets.txt\n');
  const result = await update(dir);
  expect(result.conflicts).toEqual([]);
  expect(await exists(dir, 'src/widgets.txt')).toBe(false);
  expect(await read(dir, 'src/parts.txt')).toBe('widgets of demo\none\ntwo, our way\nthree\nfour\n');
  expect(result.outcomes.find((o) => o.path === 'src/parts.txt')).toEqual({
    path: 'src/parts.txt',
    action: 'merged',
    note: 'moved from src/widgets.txt',
  });
  expect(await read(dir, 'src/mine.txt')).toBe('our page; see src/parts.txt\n');
  expect(await read(dir, 'src/index.txt')).toBe('see src/parts.txt\n');
  expect(result.lock.files['src/parts.txt']).toBeDefined();
  expect(result.lock.files['src/widgets.txt']).toBeUndefined();
});

test('unchanged files take the new version, new files arrive, and kit.lock lists what the kit ships', async () => {
  const dir = await copy();
  const result = await update(dir);
  expect(result.conflicts).toEqual([]);
  expect(await read(dir, 'settings.txt')).toBe('colour = green\nsize = 10\nname = demo\n');
  expect(await read(dir, 'src/added.txt')).toBe('new in two\n');
  expect(Object.keys(result.lock.files).toSorted()).toEqual(
    ['PROTECTED', 'README.md', 'core/session.txt', 'settings.txt', 'src/added.txt', 'src/index.txt', 'src/parts.txt'],
  );
  for (const [path, hash] of Object.entries(result.lock.files)) expect(sha256(await read(dir, path))).toBe(hash);
  expect(await exists(dir, 'kit.lock.template')).toBe(false);
});

test('the protected core is replaced whole, and verify turns green', async () => {
  const dir = await copy();
  await writeFile(join(dir, 'core/session.txt'), 'session v1, patched here\n');
  const before = await verifyCopy(dir);
  expect(before).toEqual({ ok: false, problems: ["core/session.txt: differs from the kit's"], checked: 2 });
  const result = await update(dir);
  expect(actionOf(result, 'core/session.txt')).toBe('replaced');
  expect(await read(dir, 'core/session.txt')).toBe('session v2\n');
  expect(await verifyCopy(dir)).toEqual({ ok: true, problems: [], checked: 2 });
});

test('a copy renamed by new-app is merged under its own name, and the lock keeps the name', async () => {
  const dir = await copy('acme');
  expect(await read(dir, 'README.md')).toBe('# acme\n\nThe acme app.\n\nVersion one of the kit.\n');
  await writeFile(join(dir, 'README.md'), '# acme\n\nThe acme app, made ours.\n\nVersion one of the kit.\n');
  const result = await update(dir);
  expect(result.conflicts).toEqual([]);
  expect(await read(dir, 'README.md')).toBe('# acme\n\nThe acme app, made ours.\n\nVersion two of the kit.\n');
  expect(await read(dir, 'settings.txt')).toBe('colour = green\nsize = 10\nname = acme\n');
  expect(result.lock.app).toBe('acme');
});

test("a copy the harness renamed in two passes is updated the same way", async () => {
  // new-app renames `demo` to `acme-demo`, then its snake pass `demo` again: `acme-acme_demo`.
  const parent = await mkdtemp(join(tmpdir(), 'lf-kit-test-copy-'));
  cleanups.push(() => rm(parent, { recursive: true, force: true }));
  const dir = join(parent, 'copy');
  await createCopy({ dir, snapshot: kit.base, app: 'acme-demo', style: 'two-pass' });
  expect(await read(dir, 'settings.txt')).toBe('colour = blue\nsize = 10\nname = acme-acme_demo\n');
  await writeFile(join(dir, 'README.md'), (await read(dir, 'README.md')).replace('app.', 'app, made ours.'));
  const result = await update(dir);
  expect(result.conflicts).toEqual([]);
  expect(result.notes).toContain("the copy was renamed as the harness's new-app renames (two passes); the update renames the same way");
  expect(await read(dir, 'settings.txt')).toBe('colour = green\nsize = 10\nname = acme-acme_demo\n');
  expect(await read(dir, 'README.md')).toBe('# acme-acme_demo\n\nThe acme-acme_demo app, made ours.\n\nVersion two of the kit.\n');
});

test("a copy new-app renamed by the shared rule merges its Rust paths under the snake name", async () => {
  // A hyphen-free template name in a Rust path takes the snake name, so the merge base compiles.
  const withRust = (snapshot: typeof kit.base, text: string) => ({
    ...snapshot,
    files: new Map([...snapshot.files, ['src/lib.rs', { text, executable: false }]]),
  });
  const rust = (version: string) => `use demo_core::Seq;\nuse crate::demo;\n\nfn main() {}\n\n// demo, version ${version}\n`;
  const base = withRust(kit.base, rust('one'));
  const next = withRust(kit.update, rust('two'));
  const parent = await mkdtemp(join(tmpdir(), 'lf-kit-test-copy-'));
  cleanups.push(() => rm(parent, { recursive: true, force: true }));
  const dir = join(parent, 'copy');
  await createCopy({ dir, snapshot: base, app: 'acme-demo' });
  expect(await read(dir, 'src/lib.rs')).toBe(
    'use acme_demo_core::Seq;\nuse crate::acme_demo;\n\nfn main() {}\n\n// acme-demo, version one\n',
  );
  await writeFile(join(dir, 'src/lib.rs'), (await read(dir, 'src/lib.rs')).replace('use crate', 'pub use crate'));
  const result = await updateCopy({ dir, base, next, env: process.env });
  if (typeof result === 'string') throw new Error(result);
  expect(result.conflicts).toEqual([]);
  expect(result.notes.filter((note) => note.includes('two passes') || note.includes('differ'))).toEqual([]);
  expect(await read(dir, 'src/lib.rs')).toBe(
    'use acme_demo_core::Seq;\npub use crate::acme_demo;\n\nfn main() {}\n\n// acme-demo, version two\n',
  );
  expect(await read(dir, 'settings.txt')).toBe('colour = green\nsize = 10\nname = acme-demo\n');
});

test('a two-pass copy is told apart by the file where the two styles differ', async () => {
  // Renamed to `acme`, the styles differ only in a word that holds the name: two passes made `acmes`.
  const withWords = (snapshot: typeof kit.base, text: string) => ({
    ...snapshot,
    files: new Map([...snapshot.files, ['src/words.txt', { text, executable: false }]]),
  });
  const base = withWords(kit.base, 'demos of demo\n');
  const next = withWords(kit.update, 'demos of demo, version two\n');
  const parent = await mkdtemp(join(tmpdir(), 'lf-kit-test-copy-'));
  cleanups.push(() => rm(parent, { recursive: true, force: true }));
  const dir = join(parent, 'copy');
  await createCopy({ dir, snapshot: base, app: 'acme', style: 'two-pass' });
  const result = await updateCopy({ dir, base, next, env: process.env });
  if (typeof result === 'string') throw new Error(result);
  expect(result.notes).toContain("the copy was renamed as the harness's new-app renames (two passes); the update renames the same way");
  expect(await read(dir, 'src/words.txt')).toBe('acmes of acme, version two\n');
});

test("the copy's own executable bit stays when the kit did not change the file's mode", async () => {
  const dir = await copy();
  await writeFile(join(dir, 'README.md'), '# demo\n\nThe demo app, made ours.\n\nVersion one of the kit.\n');
  await chmod(join(dir, 'README.md'), 0o755);
  await update(dir);
  expect((await stat(join(dir, 'README.md'))).mode & 0o111).not.toBe(0);
});

test('a wrong app name is refused before anything is written', async () => {
  const dir = await copy('acme');
  const lockBefore = await read(dir, 'kit.lock');
  // The lock names the app; a harness lock does not, and the caller names it with --app.
  await writeFile(join(dir, 'kit.lock'), lockBefore.replace('  "app": "acme",\n', ''));
  const result = await updateCopy({ dir, base: kit.base, next: kit.update, env: process.env, app: 'other' });
  expect(result).toMatch(/gives none of the files kit\.lock lists; is the app name right/);
  expect(await read(dir, 'settings.txt')).toBe('colour = blue\nsize = 10\nname = acme\n');
  expect(await update(dir, 'acme')).toMatchObject({ conflicts: [] });
});

test('a file the formatter changed after the copy counts as unchanged through its locked hash', async () => {
  const dir = await copy();
  await writeFile(join(dir, 'settings.txt'), 'colour = blue\nsize  = 10\nname = demo\n');
  const lock = await read(dir, 'kit.lock');
  await writeFile(
    join(dir, 'kit.lock'),
    lock.replace(sha256('colour = blue\nsize = 10\nname = demo\n'), sha256('colour = blue\nsize  = 10\nname = demo\n')),
  );
  const result = await update(dir);
  expect(actionOf(result, 'settings.txt')).toBe('updated');
  expect(result.notes).toEqual([
    "1 of 7 locked files differ from the template at the locked commit (formatted after the copy?); their hash in kit.lock counts as unchanged",
  ]);
});

test('a symbolic link in the copy is refused, and nothing is written', async () => {
  const dir = await copy();
  const outside = await mkdtemp(join(tmpdir(), 'lf-kit-test-outside-'));
  cleanups.push(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'target.txt'), 'not the copy\n');
  await rm(join(dir, 'settings.txt'));
  await symlink(join(outside, 'target.txt'), join(dir, 'settings.txt'));
  const lock = await read(dir, 'kit.lock');
  expect(await updateCopy({ dir, base: kit.base, next: kit.update, env: process.env })).toBe(
    'settings.txt is a symbolic link; lf-kit does not follow one',
  );
  expect(await read(outside, 'target.txt')).toBe('not the copy\n');
  expect(await read(dir, 'kit.lock')).toBe(lock);
});

test('a symbolic link on the way to a file is refused', async () => {
  const dir = await copy();
  const outside = await mkdtemp(join(tmpdir(), 'lf-kit-test-outside-'));
  cleanups.push(() => rm(outside, { recursive: true, force: true }));
  await rm(join(dir, 'core'), { recursive: true });
  await symlink(outside, join(dir, 'core'));
  expect(await updateCopy({ dir, base: kit.base, next: kit.update, env: process.env })).toBe(
    'core is a symbolic link; lf-kit does not follow one',
  );
  expect(await exists(outside, 'session.txt')).toBe(false);
});

test('a lock with a path that leaves the copy is refused', async () => {
  const dir = await copy();
  const lock = await read(dir, 'kit.lock');
  await writeFile(join(dir, 'kit.lock'), lock.replace('"README.md"', '"../README.md"'));
  expect(await updateCopy({ dir, base: kit.base, next: kit.update, env: process.env })).toBe(
    'kit.lock: "../README.md" is not a path inside the copy',
  );
});

test('a template with a symbolic link is refused', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lf-kit-test-linked-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await git(dir, 'init', '-q');
  await mkdir(join(dir, 'templates/demo'), { recursive: true });
  await writeFile(join(dir, 'templates/demo/README.md'), '# demo\n');
  await symlink('/etc/hosts', join(dir, 'templates/demo/hosts'));
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-qm', 'linked');
  const commit = await git(dir, 'rev-parse', 'HEAD');
  expect(await readSnapshot(localRepo(dir, process.env), { commit, path: 'templates/demo', template: 'demo' })).toBe(
    'hosts is a symbolic link; a template holds regular files only',
  );
});

test('a codemod whose rename does not match the two versions is refused', async () => {
  const dir = await copy();
  const codemods = new Map(kit.update.codemods);
  codemods.set('demo-0.2.0-bad.json', {
    name: 'demo-0.2.0-bad.json',
    template: 'demo',
    version: '0.2.0',
    renames: [{ from: 'README.md', to: 'src/added.txt' }],
    replacements: [],
  });
  const result = await updateCopy({ dir, base: kit.base, next: { ...kit.update, codemods }, env: process.env });
  expect(result).toMatch(/^codemods\/demo-0\.2\.0-bad\.json: README\.md to src\/added\.txt is not a rename/);
});

test("a codemod of a template whose name extends this one's, or of another template, is skipped", () => {
  expect(kit.update.codemods.has('demo-admin-0.2.0-elsewhere.json')).toBe(false);
  expect(kit.update.codemods.has('demo-0.2.0-misfiled.json')).toBe(false);
});

test('two codemods that move files to one path are refused', async () => {
  const dir = await copy();
  const codemods = new Map(kit.update.codemods);
  codemods.set('demo-0.2.0-twice.json', {
    name: 'demo-0.2.0-twice.json',
    template: 'demo',
    version: '0.2.0',
    renames: [{ from: 'legacy.txt', to: 'src/parts.txt' }],
    replacements: [],
  });
  const result = await updateCopy({ dir, base: kit.base, next: { ...kit.update, codemods }, env: process.env });
  expect(result).toMatch(/^codemods\/demo-0\.2\.0-twice\.json: legacy\.txt to src\/parts\.txt is not a rename/);
});

test('the snapshot reads kit.lock.template, PROTECTED and only its own codemods', () => {
  expect(kit.update.meta).toEqual({
    template: 'demo',
    repository: 'Nielshen/loopfactory-kit',
    path: 'templates/demo',
    version: '0.2.0',
  });
  expect(kit.update.protected).toEqual(['core/']);
  expect([...kit.update.codemods.keys()]).toEqual(['demo-0.1.0-uno.json', 'demo-0.2.0-parts.json']);
  expect(kit.update.files.has('kit.lock.template')).toBe(false);
});
