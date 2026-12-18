import { fileURLToPath } from 'node:url';
import { expect, test } from 'bun:test';

const dir = new URL('../curated/', import.meta.url);
const text = (path: string) => Bun.file(new URL(path, dir)).text();

interface Named {
  name: string;
}
const names = (value: unknown): string[] => (Array.isArray(value) ? (value as Named[]).map((entry) => entry.name) : []);

/** Every `code` span of the README's section between two headings. */
function spans(readme: string, from: string, to: string): Set<string> {
  const start = readme.indexOf(from);
  const end = readme.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`README.md lacks the section ${from}`);
  return new Set([...readme.slice(start, end).matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? ''));
}

test('crates.toml and the README table name the same crates', async () => {
  const toml = Bun.TOML.parse(await text('crates.toml')) as { crate?: unknown; refused?: unknown };
  const readme = await text('README.md');
  const listed = names(toml.crate);
  expect(new Set(listed).size).toBe(listed.length);

  // The second column of the table holds the crates and the kit traits.
  const section = readme.slice(readme.indexOf('## Rust crates'), readme.indexOf('### Not used'));
  const cells = section.split('\n').filter((line) => line.startsWith('| ')).map((line) => line.split('|')[2] ?? '');
  const table = cells.flatMap((cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? ''));
  const crates = table.filter((span) => !span.startsWith('kit::') && !span.startsWith('wasi:'));
  expect(crates.toSorted()).toEqual(listed.toSorted());

  const refused = spans(readme, '### Not used', '### Amendment');
  for (const name of names(toml.refused)) expect(refused).toContain(name);
});

test('no crate is both listed and refused outright', async () => {
  const toml = Bun.TOML.parse(await text('crates.toml')) as {
    crate?: Named[];
    refused?: (Named & { features?: string[] })[];
  };
  const listed = new Set(names(toml.crate));
  const outright = (toml.refused ?? []).filter((entry) => !entry.features).map((entry) => entry.name);
  expect(outright.filter((name) => listed.has(name))).toEqual([]);
});

test('npm.toml and the README tables name the same packages', async () => {
  const toml = Bun.TOML.parse(await text('npm.toml')) as { package?: unknown };
  const readme = await text('README.md');
  const listed = names(toml.package);
  expect(new Set(listed).size).toBe(listed.length);

  const start = readme.indexOf('Shipped to the browser:');
  const end = readme.indexOf('shadcn/ui is not a package');
  const table = new Set([...readme.slice(start, end).matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? ''));
  expect([...table].sort()).toEqual([...listed].sort());
});

test('every dependency of a template is on the curated npm list, with its use', async () => {
  const toml = Bun.TOML.parse(await text('npm.toml')) as { package?: (Named & { use?: string })[] };
  const use = new Map((toml.package ?? []).map((entry) => [entry.name, entry.use]));
  const unlisted: string[] = [];
  const root = fileURLToPath(new URL('..', dir));
  const seen: string[] = [];
  for (const pattern of ['templates/*/package.json', 'templates/*/web/package.json']) {
    for await (const path of new Bun.Glob(pattern).scan(root)) seen.push(path);
  }
  for (const path of seen) {
    const manifest = (await Bun.file(new URL(`../${path}`, dir)).json()) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const runtime = Object.keys(manifest.dependencies ?? {});
    const dev = Object.keys(manifest.devDependencies ?? {});
    for (const name of [...runtime, ...dev]) {
      if (name.startsWith('@loopfactory/')) continue;
      if (!use.has(name)) unlisted.push(`${path}: ${name} is not listed`);
      else if (runtime.includes(name) && use.get(name) !== 'runtime') unlisted.push(`${path}: ${name} is listed for dev only`);
    }
  }
  expect(seen).toContain('templates/wasm-app/package.json');
  expect(unlisted).toEqual([]);
});
