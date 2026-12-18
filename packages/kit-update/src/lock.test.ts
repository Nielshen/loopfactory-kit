import { expect, test } from 'bun:test';
import { formatLock, isProtected, isSafePath, parseLock, parseProtected, renamed, sha256 } from './lock.ts';

/** A kit.lock as the harness's new-app writes it (src/kit-template.ts, `lock` and `relockKit`). */
const HARNESS_LOCK = `{
  "template": "wasm-app",
  "repository": "Nielshen/loopfactory-kit",
  "path": "templates/wasm-app",
  "version": "unreleased",
  "commit": "ac9468d3eb9bc04c9e99aa4cd96cd9352d7e1f2a",
  "files": {
    ".gitignore": "${sha256('a')}",
    "Cargo.toml": "${sha256('b')}",
    "test/smoke.sh": "${sha256('c')}"
  },
  "executable": [
    "test/smoke.sh"
  ]
}
`;

test("the harness's kit.lock parses and is written back byte for byte", () => {
  const lock = parseLock(HARNESS_LOCK);
  if (typeof lock === 'string') throw new Error(lock);
  expect(lock.template).toBe('wasm-app');
  expect(lock.executable).toEqual(['test/smoke.sh']);
  expect(formatLock(lock)).toBe(HARNESS_LOCK);
});

test('app is the one addition, written only when the copy has another name', () => {
  const lock = parseLock(HARNESS_LOCK);
  if (typeof lock === 'string') throw new Error(lock);
  expect(formatLock({ ...lock, app: 'wasm-app' })).toBe(HARNESS_LOCK);
  const named = formatLock({ ...lock, app: 'shop' });
  expect(named).toContain('"commit": "ac9468d3eb9bc04c9e99aa4cd96cd9352d7e1f2a",\n  "app": "shop",\n  "files"');
  expect(parseLock(named)).toMatchObject({ app: 'shop' });
});

test('a lock of the plain interface takes the kit repository and the template path', () => {
  const lock = parseLock(
    JSON.stringify({ template: 'portal', version: '0.1.0', commit: 'a'.repeat(40), files: { 'src/host.rs': sha256('x') } }),
  );
  expect(lock).toMatchObject({ repository: 'Nielshen/loopfactory-kit', path: 'templates/portal' });
});

test.each([
  [{ commit: 'main' }, 'kit.lock: commit is not a full 40-hex commit'],
  [{ commit: 'A'.repeat(40) }, 'kit.lock: commit is not a full 40-hex commit'],
  [{ path: '../elsewhere' }, 'kit.lock: path is not a relative directory'],
  [{ repository: 'https://example.com/x' }, 'kit.lock: repository is not owner/name'],
  [{ files: { '/etc/passwd': sha256('x') } }, 'kit.lock: "/etc/passwd" is not a path inside the copy'],
  [{ files: { 'a/../../b': sha256('x') } }, 'kit.lock: "a/../../b" is not a path inside the copy'],
  [{ files: { '.GIT/config': sha256('x') } }, 'kit.lock: ".GIT/config" is not a path inside the copy'],
  [{ files: { 'kit.lock': sha256('x') } }, 'kit.lock: "kit.lock" is not a path inside the copy'],
  [{ files: { a: 'not-a-hash' } }, 'kit.lock: the hash of a is not a sha256'],
  [{ executable: ['b'] }, 'kit.lock: executable lists a file that files does not'],
  [{ version: '1.0; rm -rf' }, 'kit.lock: version is not a version'],
])('a bad lock is refused: %j', (change, message) => {
  const base = { template: 'demo', version: '1', commit: 'a'.repeat(40), files: { a: sha256('x') } };
  expect(parseLock(JSON.stringify({ ...base, ...change }))).toBe(message);
});

test('a safe path stays below the copy', () => {
  for (const path of ['a', 'web/src/api/client.ts', '.config/nextest.toml', 'a..b']) expect(isSafePath(path)).toBe(true);
  for (const path of ['', '/a', 'a/', 'a//b', './a', 'a/../b', '..', 'a\\b', 'a\nb', '.git/hooks/x', 'x/.Git'])
    expect(isSafePath(path)).toBe(false);
});

test('PROTECTED lists files and directories, with comments, and protects itself', () => {
  const entries = parseProtected('# the core\nsrc/host.rs\nsrc/platform/  # all of it\n\n');
  expect(entries).toEqual(['src/host.rs', 'src/platform/']);
  if (typeof entries === 'string') throw new Error(entries);
  expect(isProtected('src/platform/wire/ops.rs', entries)).toBe(true);
  expect(isProtected('src/platformer.rs', entries)).toBe(false);
  expect(isProtected('PROTECTED', [])).toBe(true);
  expect(parseProtected('src/../x\n')).toBe('PROTECTED:1: "src/../x" is not a path inside the copy');
});

test('the rename is one pass: a name that holds the template name is not renamed twice', () => {
  expect(renamed('portal and portal_x', 'portal', 'acme-portal')).toBe('acme-portal and acme_portal_x');
  expect(renamed('wasm-app, wasm_app', 'wasm-app', 'shop-app')).toBe('shop-app, shop_app');
  expect(renamed('same', 'demo', 'demo')).toBe('same');
  // The harness's old two passes, kept to update a copy new-app made before a2ed56a.
  expect(renamed('portal and portal_x', 'portal', 'acme-portal', 'two-pass')).toBe('acme-acme_portal and acme-acme_portal_x');
});

interface RenameCase {
  readonly template: string;
  readonly app: string;
  readonly input: string;
  readonly expected: string;
  readonly note?: string;
}

const contract = (await Bun.file(new URL('../fixtures/rename-contract.json', import.meta.url)).json()) as {
  readonly cases: readonly RenameCase[];
};

test("the rename contract: each case renames as the harness's new-app renames it", () => {
  expect(contract.cases.length).toBeGreaterThan(0);
  for (const { template, app, input, expected } of contract.cases)
    expect({ template, app, input, output: renamed(input, template, app) }).toEqual({ template, app, input, output: expected });
});

test('the rename contract pins the known gaps it shares with the harness', () => {
  const gaps = contract.cases.filter((one) => one.note?.startsWith('known gap') === true).map((one) => one.input);
  expect(gaps).toEqual(['mod portal;', 'let portal = 1;']);
});
