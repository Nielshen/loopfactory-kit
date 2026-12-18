import { expect, test } from 'bun:test';
import { parseAppManifest } from '../packages/manifest/src/index.ts';

/** The templates that are wasmCloud components: Rust at the root, the UI in web/. */
const components = ['wasm-app', 'portal'] as const;
type Component = (typeof components)[number];

const read = (template: Component, path: string) =>
  Bun.file(new URL(`../templates/${template}/${path}`, import.meta.url)).text();

async function manifest(template: Component) {
  const result = parseAppManifest(await read(template, 'app.toml'));
  if ('errors' in result) throw new Error(result.errors.map((e) => `${e.path}: ${e.message}`).join('\n'));
  return result;
}

for (const template of components) {
  test(`the ${template} template has a valid app.toml`, async () => {
    expect((await manifest(template)).warnings).toEqual([]);
  });

  test(`the ${template} build names the component its Cargo.toml builds`, async () => {
    const name = (await read(template, 'Cargo.toml')).match(/^name = "([^"]+)"$/m)?.[1] ?? '(missing)';
    const wash = await read(template, '.wash/config.yaml');
    expect(wash).toContain(`component_path: target/wasm32-wasip2/release/${name.replaceAll('-', '_')}.wasm`);
  });
}

test('the component templates share one Rust toolchain, the one CI pins', async () => {
  // CI pins the sha256 of one channel manifest for every template.
  expect(await read('portal', 'rust-toolchain.toml')).toBe(await read('wasm-app', 'rust-toolchain.toml'));
});

test('the kit traits and fakes are the same in both component templates', async () => {
  // A copy until the kit ships them as one crate; change both together.
  for (const file of ['src/kit/mod.rs', 'src/kit/fake.rs']) {
    expect(await read('portal', file)).toBe(await read('wasm-app', file));
  }
});

test('the wasm-app code uses only what its app.toml names', async () => {
  const { manifest: app } = await manifest('wasm-app');
  const source = await read('wasm-app', 'src/app.rs');
  const constant = (name: string) => source.match(new RegExp(`pub const ${name}: &str = "([^"]+)";`))?.[1];

  const kv = app.capabilities?.keyvalue;
  const buckets = typeof kv === 'object' ? kv.buckets : [];
  expect(buckets).toContain(constant('NOTES_BUCKET') ?? '(missing)');
  expect((app.call ?? []).map((c) => c.subject)).toContain(constant('GREETER_SUBJECT') ?? '(missing)');
});

test('the wasm-app dev grants match app.toml', async () => {
  const wash = await read('wasm-app', '.wash/config.yaml');
  expect(wash).toContain('subject-allow: greeter.greet');
  expect(wash).toContain('bucket-allow: notes');
});

test('the portal asks for nothing yet, and its world imports only built-in WASI', async () => {
  const { manifest: app } = await manifest('portal');
  expect(app.capabilities).toBeUndefined();
  expect(app.call ?? []).toEqual([]);
  const imports = [...(await read('portal', 'wit/world.wit')).matchAll(/^\s*import ([^;]+);/gm)].map((m) => m[1]);
  expect(imports.filter((name) => !name?.startsWith('wasi:'))).toEqual([]);
  expect(await read('portal', '.wash/config.yaml')).not.toContain('plugins:');
});
