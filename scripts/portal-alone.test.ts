import { afterAll, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../packages/kit-update/src/source.ts';
import { verifyCopy } from '../packages/kit-update/src/verify.ts';
import { lockOf, writePortal } from './portal-alone.ts';

const work = await mkdtemp(join(tmpdir(), 'portal-alone-'));
afterAll(() => rm(work, { recursive: true, force: true }));
const dir = join(work, 'portal');
await writePortal(dir);

const packageLines = (lock: string) => lock.split('\n').filter((line) => /^ {4}"[^"]+": \[/.test(line));

test('the same commit gives the same files, and a directory that holds something is refused', async () => {
  const again = join(work, 'again');
  await writePortal(again);
  const names = (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1));
  expect(names.length).toBeGreaterThan(300);
  for (const name of names) expect(await readFile(join(again, name))).toEqual(await readFile(join(dir, name)));
  expect(writePortal(again)).rejects.toThrow('is not empty');
});

test('it holds the workspace packages its manifests ask for, at the versions of the kit', async () => {
  expect((await readdir(join(dir, 'packages'))).toSorted()).toEqual(['console-protocol', 'files', 'manifest', 'tokens']);
  const kit = await readFile(join(import.meta.dir, '..', 'bun.lock'), 'utf8');
  const { text } = lockOf(kit);
  const theirs = new Set(packageLines(kit));
  const added = packageLines(text).filter((line) => !theirs.has(line));
  expect(added).toEqual(['    "portal-web": ["portal-web@workspace:web"],']);
  expect(packageLines(text).some((line) => line.includes('"html-validate"'))).toBe(false);
});

test('its image is built in its own directory, and its protected files are the template’s', async () => {
  const containerfile = await readFile(join(dir, 'Containerfile'), 'utf8');
  expect(containerfile.match(/^ARG APP=.*$/gm)).toEqual(['ARG APP=.', 'ARG APP=.']);
  expect(await verifyCopy(dir)).toMatchObject({ ok: true });
});

// As the Containerfile's first stage; the image in CI covers the crates.
test('it installs with the lockfile frozen, builds its UI and passes its tests, with nothing of the kit above it', async () => {
  // `bun test` sets NODE_ENV, which would give the pages a development build.
  const { NODE_ENV: _, ...env } = process.env as Record<string, string>;
  const bun = async (...args: string[]) => {
    const done = await run([process.execPath, ...args], { cwd: dir, env });
    expect(done.code, `${args.join(' ')}: ${done.stderr}`).toBe(0);
  };
  await bun('install', '--frozen-lockfile', '--ignore-scripts');
  await bun('run', '--cwd', 'web', 'build');
  expect(await readdir(join(dir, 'web/dist'))).toContain('index.html');
  await bun('run', '--cwd', 'web', 'test');
}, 240_000);
