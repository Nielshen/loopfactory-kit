import { expect, test } from 'bun:test';

/**
 * The Rust templates' configs meet the harness's `rust-wasm`
 * shape, so a copy the harness's `new-app` makes passes the harness's
 * `check`: `toolchain-config` compares `clippy.toml`, a member's
 * `clippy.toml` and `deny.toml` with the shape's, and `loosened` the
 * workspace lints. The templates' `clippy.toml` and `deny.toml` are
 * protected, so the copy keeps the kit's text even where it misses the
 * shape's.
 *
 * The kit pins no harness commit, so the shape's files are a vendored
 * copy: `fixtures/harness-rust-wasm/source.json` names the repository,
 * the commit and the path of each.
 *
 * The portal is a native server, for which the vendored commit has no
 * shape. `forNativeServer` names what its `deny.toml` may hold in place of
 * the shape's text; it goes when the fixtures move to a commit with the
 * shape `rust-native`.
 */

interface Source {
  readonly commit: string;
  readonly files: Readonly<Record<string, string>>;
  readonly rendered: Readonly<Record<string, string>>;
  readonly narrowable: Readonly<Record<string, readonly string[]>>;
  readonly extendable: Readonly<Record<string, readonly string[]>>;
}

/** The lists of a config a product may shorten or lengthen. */
interface Lists {
  readonly narrowable: readonly string[] | undefined;
  readonly extendable: readonly string[] | undefined;
}

const SHAPE = new URL('fixtures/harness-rust-wasm/', import.meta.url);
const source = (await Bun.file(new URL('source.json', SHAPE)).json()) as Source;
const templates = ['portal', 'wasm-app'] as const;
type Template = (typeof templates)[number];

const shapeText = (path: string) => Bun.file(new URL(path, SHAPE)).text();
const templateFile = (template: Template, path: string) =>
  Bun.file(new URL(`../templates/${template}/${path}`, import.meta.url));

/** The shape's file for a project named `app`, as the harness renders it. */
async function rendered(path: string, app: string): Promise<string> {
  const file = source.rendered[path];
  if (file === undefined) throw new Error(`source.json renders no ${path}`);
  return (await shapeText(file)).replaceAll('{{app}}', app);
}

/**
 * The template's file with its crate renamed to `app`, as `new-app`
 * renames a copy: the name as a quoted string (the `deny.toml` wrappers).
 */
const renamedTo = (text: string, template: Template, app: string) => text.replaceAll(`"${template}"`, `"${app}"`);
const OTHER_APP = 'acme-shop';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Every non-table value of a parsed TOML document by its dotted key. */
function leaves(value: unknown, prefix = ''): Map<string, unknown> {
  const found = new Map<string, unknown>();
  if (!isRecord(value)) return found;
  for (const [key, child] of Object.entries(value)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (isRecord(child)) for (const [inner, leaf] of leaves(child, path)) found.set(inner, leaf);
    else found.set(path, child);
  }
  return found;
}

/** A value as JSON with the keys of every table sorted. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isRecord(inner) ? Object.fromEntries(Object.entries(inner).toSorted(([a], [b]) => (a < b ? -1 : 1))) : inner,
  );
}

/** Both are lists, and every entry of `part` is one of `whole`. */
function isSubset(part: unknown, whole: unknown): boolean {
  if (!Array.isArray(part) || !Array.isArray(whole)) return false;
  const allowed = new Set(whole.map(canonical));
  return part.every((entry) => allowed.has(canonical(entry)));
}

/**
 * The dotted keys a `# product:` comment marks in the shape's TOML: the
 * next key after it, set or commented out. The product fills those lists.
 */
function productKeys(text: string): string[] {
  const marked: string[] = [];
  let table = '';
  let pending = false;
  for (const line of text.split('\n')) {
    const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/u.exec(line);
    if (header !== null) {
      table = header[1] ?? '';
      pending = false;
    } else if (/^\s*#\s*product:/u.test(line)) pending = true;
    else if (pending && line.trim() === '') pending = false;
    else if (pending) {
      const key = /^\s*(?:#\s*)?([A-Za-z0-9_-]+)\s*=/u.exec(line)?.[1];
      if (key === undefined) continue;
      marked.push(table === '' ? key : `${table}.${key}`);
      pending = false;
    }
  }
  return marked;
}

/**
 * How `own` misses the shape's TOML `shaped`: a key the shape sets that is
 * missing or holds another value, and a key the shape does not set. A
 * narrowable list may lose entries and an extendable one gain entries;
 * a list the product fills (`# product:`) may hold anything.
 */
function drift(shaped: string, own: string, lists: Lists): string[] {
  const products = productKeys(shaped);
  const isProducts = (key: string) => products.some((mark) => key === mark || key.startsWith(`${mark}.`));
  const want = leaves(Bun.TOML.parse(shaped));
  const have = leaves(Bun.TOML.parse(own));
  const findings: string[] = [];
  for (const [key, value] of want) {
    if (isProducts(key)) continue;
    const given = have.get(key);
    if (given === undefined) findings.push(`${key} is missing; the shape sets ${canonical(value)}`);
    else if (
      canonical(given) !== canonical(value) &&
      !(lists.narrowable?.includes(key) === true && isSubset(given, value)) &&
      !(lists.extendable?.includes(key) === true && isSubset(value, given))
    )
      findings.push(`${key} is ${canonical(given)}; the shape sets ${canonical(value)}`);
  }
  for (const key of have.keys())
    if (!want.has(key) && !isProducts(key)) findings.push(`${key} is not in the shape`);
  return findings;
}

/** The shape's `deny.toml` as a native server needs it; each change is one place. */
function forNativeServer(shaped: string): string {
  const changes = [
    // The image's target. A WebAssembly target would pull in no crate of a server.
    ['"wasm32-wasip2"', '"x86_64-unknown-linux-musl"'],
    // The server is hyper itself, and hyper-util brings hyper and http-body.
    [/(crate = "hyper", wrappers = \[[^\]]*)\]/u, '$1, "hyper-util"]'],
    [/(crate = "http-body", wrappers = \[[^\]]*)\]/u, '$1, "hyper-util"]'],
  ] as const;
  return changes.reduce((text, [from, to]) => {
    const changed = text.replace(from, to);
    if (changed === text) throw new Error(`the shape's deny.toml no longer has ${String(from)}`);
    return changed;
  }, shaped);
}

/** The shape's config for a template: the portal's `deny.toml` is a native server's. */
async function shapeFor(template: Template, config: string, app: string): Promise<string> {
  const shaped = await rendered(config, app);
  return template === 'portal' && config === 'deny.toml' ? forNativeServer(shaped) : shaped;
}

/**
 * What a template sets beyond the shape, as `drift` words it: the one
 * advisory the portal ignores (its reason is in the file), and scripts that
 * come with ring and two others, by their build.rs's checksum.
 */
function beyondTheShape(template: Template, config: string, own: string): readonly string[] {
  if (template !== 'portal' || config !== 'deny.toml') return [];
  const ignored = leaves(Bun.TOML.parse(own)).get('advisories.ignore');
  expect(Array.isArray(ignored) ? ignored.map((entry: unknown) => (isRecord(entry) ? entry['id'] : entry)) : []).toEqual([
    'RUSTSEC-2026-0620',
  ]);
  return [
    `advisories.ignore is ${canonical(ignored)}; the shape sets []`,
    'bans.build.bypass is not in the shape',
  ];
}

const LEVELS = ['allow', 'warn', 'deny', 'forbid'];

/** Each lint of `[workspace.lints]` with its level and priority. */
function lints(manifest: string): Map<string, { level: number; priority: number }> {
  const table = leaves((Bun.TOML.parse(manifest) as { workspace?: { lints?: unknown } }).workspace?.lints);
  const found = new Map<string, { level: number; priority: number }>();
  for (const [key, value] of table) {
    const lint = key.replace(/\.(?:level|priority)$/u, '');
    const entry = found.get(lint) ?? { level: -1, priority: 0 };
    if (key.endsWith('.priority') && typeof value === 'number') entry.priority = value;
    else if (typeof value === 'string') entry.level = LEVELS.indexOf(value);
    found.set(lint, entry);
  }
  return found;
}

/** The shape's lints that `manifest` drops, lowers or moves to another priority. */
function loosened(shaped: string, manifest: string): string[] {
  const own = lints(manifest);
  return [...lints(shaped)].flatMap(([lint, want]) => {
    const have = own.get(lint);
    if (have === undefined) return [`${lint} is missing; the shape sets ${LEVELS[want.level]}`];
    if (have.level < want.level) return [`${lint} is ${LEVELS[have.level]}; the shape sets ${LEVELS[want.level]}`];
    if (have.priority !== want.priority) return [`${lint} has priority ${have.priority}; the shape's is ${want.priority}`];
    return [];
  });
}

const listsOf = (config: string): Lists => ({
  narrowable: source.narrowable[config],
  extendable: source.extendable[config],
});

const configs = ['clippy.toml', 'deny.toml'] as const;
const members = Object.keys(source.rendered).filter((path) => path.startsWith('crates/'));

test('the vendored shape files are the harness commit source.json names', () => {
  expect(source.commit).toMatch(/^[0-9a-f]{40}$/u);
  for (const path of Object.keys(source.files)) expect(Bun.file(new URL(path, SHAPE)).size).toBeGreaterThan(0);
});

test('the comparison catches a missing key, a dropped entry and a lowered lint', async () => {
  const clippy = await rendered('clippy.toml', 'demo');
  const lists = listsOf('clippy.toml');
  expect(drift(clippy, clippy, lists)).toEqual([]);
  const withoutLimit = clippy.replace(/^too-many-lines-threshold = .*$/mu, '');
  expect(drift(clippy, withoutLimit, lists)).toEqual(['too-many-lines-threshold is missing; the shape sets 60']);
  const withoutEntry = clippy.replace(/^ {2}\{ path = "std::dbg".*\n/mu, '');
  expect(drift(clippy, withoutEntry, lists)).toHaveLength(1);
  const longer = clippy.replace('disallowed-macros = [', 'disallowed-macros = [\n  { path = "std::todo", reason = "r" },');
  expect(drift(clippy, longer, lists)).toEqual([]);
  const cargo = await rendered('Cargo.toml', 'demo');
  expect(loosened(cargo, cargo)).toEqual([]);
  expect(loosened(cargo, cargo.replace('disallowed_types = "deny"', 'disallowed_types = "warn"'))).toEqual([
    'clippy.disallowed_types is warn; the shape sets deny',
  ]);
});

for (const template of templates) {
  for (const config of configs) {
    test(`the ${template} template's ${config} has every key and list entry of the harness shape`, async () => {
      const lists = listsOf(config);
      const own = await templateFile(template, config).text();
      const beyond = [...beyondTheShape(template, config, own)];
      expect(drift(await shapeFor(template, config, template), own, lists)).toEqual(beyond);
      // Renamed, the copy still meets the shape rendered for its name.
      expect(drift(await shapeFor(template, config, OTHER_APP), renamedTo(own, template, OTHER_APP), lists)).toEqual(beyond);
    });
  }

  test(`the ${template} template's crates have the shape's own clippy.toml`, async () => {
    const lists = listsOf('clippy.toml');
    for (const member of members) {
      const crate = member.slice(0, member.lastIndexOf('/'));
      if (!(await templateFile(template, `${crate}/Cargo.toml`).exists())) continue;
      const own = templateFile(template, member);
      expect(await own.exists()).toBe(true);
      expect(drift(await rendered(member, template), await own.text(), lists)).toEqual([]);
    }
  });

  test(`the ${template} template's workspace lints keep every lint of the harness shape`, async () => {
    const manifest = await templateFile(template, 'Cargo.toml').text();
    expect(loosened(await rendered('Cargo.toml', template), manifest)).toEqual([]);
  });
}
