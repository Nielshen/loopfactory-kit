import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureCopy, fixtureKit } from './fixture.ts';
import type { FixtureKit } from './fixture.ts';
import { verifyCopy } from './verify.ts';

let kit: FixtureKit;
const cleanups: (() => Promise<void>)[] = [];
beforeAll(async () => {
  kit = await fixtureKit();
});
afterAll(() => kit.dispose());
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function copy(): Promise<string> {
  const made = await fixtureCopy(kit);
  cleanups.push(made.dispose);
  return made.dir;
}

test('a fresh copy verifies', async () => {
  expect(await verifyCopy(await copy())).toEqual({ ok: true, problems: [], checked: 2 });
});

test('a change outside the protected core does not count', async () => {
  const dir = await copy();
  await writeFile(join(dir, 'settings.txt'), 'colour = red\n');
  expect(await verifyCopy(dir)).toMatchObject({ ok: true });
});

test('a file added inside a protected directory fails', async () => {
  const dir = await copy();
  await writeFile(join(dir, 'core/backdoor.txt'), 'let me in\n');
  expect(await verifyCopy(dir)).toEqual({ ok: false, problems: ['core/backdoor.txt: added inside the protected core'], checked: 2 });
});

test('a symbolic link added inside a protected directory fails', async () => {
  const dir = await copy();
  await symlink('../settings.txt', join(dir, 'core/linked.txt'));
  expect(await verifyCopy(dir)).toMatchObject({ ok: false, problems: ['core/linked.txt: not a regular file, inside the protected core'] });
});

test('a removed protected file fails', async () => {
  const dir = await copy();
  await rm(join(dir, 'core/session.txt'));
  expect(await verifyCopy(dir)).toMatchObject({ ok: false, problems: ['core/session.txt: removed from the protected core'] });
});

test('a shortened PROTECTED fails, and so does one that is gone', async () => {
  const dir = await copy();
  await writeFile(join(dir, 'PROTECTED'), '# nothing\n');
  expect(await verifyCopy(dir)).toMatchObject({ ok: false, problems: ["PROTECTED: differs from the kit's"] });
  await rm(join(dir, 'PROTECTED'));
  expect(await verifyCopy(dir)).toMatchObject({ ok: false, problems: ['PROTECTED: removed; kit.lock lists it'] });
});

test('a protected path the lock does not list fails', async () => {
  const dir = await copy();
  const lock = JSON.parse(await Bun.file(join(dir, 'kit.lock')).text()) as { files: Record<string, string> };
  delete lock.files['core/session.txt'];
  await writeFile(join(dir, 'kit.lock'), JSON.stringify(lock));
  expect(await verifyCopy(dir)).toMatchObject({
    ok: false,
    problems: ['core/: protected, but kit.lock lists no file in it', 'core/session.txt: added inside the protected core'],
  });
});

test('a copy without a lock cannot be verified', async () => {
  const dir = await copy();
  await rm(join(dir, 'kit.lock'));
  expect(await verifyCopy(dir)).toBe('kit.lock is missing: this is not a copy of a kit template');
});
