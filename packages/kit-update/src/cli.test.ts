import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runCli } from './cli.ts';
import { fixtureCopy, fixtureKit } from './fixture.ts';
import type { FixtureKit } from './fixture.ts';

let kit: FixtureKit;
const cleanups: (() => Promise<void>)[] = [];
beforeAll(async () => {
  kit = await fixtureKit();
});
afterAll(() => kit.dispose());
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function cli(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, { out: (l) => out.push(l), err: (l) => err.push(l), env: process.env, network: false });
  return { code, out, err };
}

async function copy(): Promise<string> {
  const made = await fixtureCopy(kit);
  cleanups.push(made.dispose);
  return made.dir;
}

test('a wrong call prints the usage and exits 2', async () => {
  for (const args of [[], ['merge'], ['update', '--to'], ['update', '--to', '1'], ['verify', '--force', 'x']])
    expect((await cli(args)).code).toBe(2);
});

test('update from a local clone of the kit: 0 when clean, and verify is green', async () => {
  const dir = await copy();
  const result = await cli(['update', '--to', '0.2.0', '--commit', kit.next, '--dir', dir, '--kit', kit.dir]);
  expect(result.err).toEqual([]);
  expect(result.code).toBe(0);
  expect(result.out).toContain('added    src/added.txt');
  expect(result.out.at(-1)).toBe(`lf-kit update: at demo 0.2.0 (${kit.next})`);
  expect(await cli(['verify', '--dir', dir])).toEqual({
    code: 0,
    out: ["lf-kit verify: the protected core is the kit's (2 file(s))"],
    err: [],
  });
});

test('update exits 1 when it leaves conflicts', async () => {
  const dir = await copy();
  await writeFile(join(dir, 'settings.txt'), 'colour = red\nsize = 10\nname = demo\n');
  const result = await cli(['update', '--to', '0.2.0', '--commit', kit.next, '--dir', dir, '--kit', kit.dir]);
  expect(result.code).toBe(1);
  expect(result.out).toContain('conflict settings.txt: 1 conflict marked');
});

test('update refuses a version the commit is not, and a commit that is not pinned', async () => {
  const dir = await copy();
  expect((await cli(['update', '--to', '0.3.0', '--commit', kit.next, '--dir', dir, '--kit', kit.dir])).err).toEqual([
    `lf-kit update: the kit at ${kit.next} is demo 0.2.0, not 0.3.0`,
  ]);
  expect((await cli(['update', '--to', '0.2.0', '--commit', 'main', '--dir', dir, '--kit', kit.dir])).err).toEqual([
    'lf-kit update: main is not a full 40-hex commit; lf-kit updates to a pinned commit only',
  ]);
});

test('without a local clone, update fetches only when the network is allowed', async () => {
  const dir = await copy();
  expect(await cli(['update', '--to', '0.2.0', '--commit', kit.next, '--dir', dir])).toEqual({
    code: 2,
    out: [],
    err: ['lf-kit update: the kit is fetched only when the caller allows the network'],
  });
});

test('verify exits 1 on a changed protected file', async () => {
  const dir = await copy();
  await writeFile(join(dir, 'core/session.txt'), 'changed\n');
  const result = await cli(['verify', '--dir', dir]);
  expect(result.code).toBe(1);
  expect(result.err[0]).toBe("core/session.txt: differs from the kit's");
});
