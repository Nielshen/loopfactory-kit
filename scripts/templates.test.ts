import { expect, test } from 'bun:test';
import { parseAppManifest } from '../packages/manifest/src/index.ts';

const dir = new URL('../templates/wasm-app/', import.meta.url);
const read = (path: string) => Bun.file(new URL(path, dir)).text();

test('the wasm-app template has a valid app.toml', async () => {
  const result = parseAppManifest(await read('app.toml'));
  if ('errors' in result) throw new Error(result.errors.map((e) => `${e.path}: ${e.message}`).join('\n'));
  expect(result.warnings).toEqual([]);
});

test('the wasm-app code uses only what its app.toml names', async () => {
  const result = parseAppManifest(await read('app.toml'));
  if ('errors' in result) throw new Error('invalid app.toml');
  const source = await read('src/app.rs');
  const constant = (name: string) => source.match(new RegExp(`pub const ${name}: &str = "([^"]+)";`))?.[1];

  const kv = result.manifest.capabilities?.keyvalue;
  const buckets = typeof kv === 'object' ? kv.buckets : [];
  expect(buckets).toContain(constant('NOTES_BUCKET') ?? '(missing)');
  expect((result.manifest.call ?? []).map((c) => c.subject)).toContain(constant('GREETER_SUBJECT') ?? '(missing)');
});

test('the wasm-app dev grants match app.toml', async () => {
  const wash = await read('.wash/config.yaml');
  expect(wash).toContain('subject-allow: greeter.greet');
  expect(wash).toContain('bucket-allow: notes');
});
