/**
 * One data path: screens read through the client, the cache and
 * `useResource`, and nothing else. These tests fail on a way around it.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { decode } from '@/api/guards';
import { ROUTES, type RouteKey, type RouteSpec } from '@/api/routes';
import { scenario, scenarios } from '../test/render';

const WEB = join(import.meta.dir, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

const FILES = [...sources(join(WEB, 'src')), ...sources(join(WEB, 'test'))].map((path) => ({
  path: relative(WEB, path),
  text: readFileSync(path, 'utf8'),
}));

/** Every module a file imports, statically or dynamically. */
export function importsOf(text: string): string[] {
  return [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '');
}

/** The imports that reach for the retired mock source. */
export function mockImports(text: string): string[] {
  return importsOf(text).filter((target) => /(^|\/|@\/)data(\/|$)/.test(target) || /(^|\/)mock(\.tsx?)?$/.test(target));
}

describe('the mock source is retired', () => {
  test('src/data is gone', () => {
    expect(existsSync(join(WEB, 'src/data'))).toBe(false);
  });

  test('no file imports data/ or a mock module', () => {
    // This file names such imports as examples; every other one may not.
    const found = FILES.filter(({ path }) => path !== 'src/one-data-path.test.ts').flatMap(({ path, text }) =>
      mockImports(text).map((target) => `${path} → ${target}`),
    );
    expect(found).toEqual([]);
  });

  test('the check catches each spelling of such an import', () => {
    for (const line of [
      "import { createMockSource } from '@/data/mock';",
      "import type { Session } from '../data/contracts';",
      "const m = await import('./data/mock');",
      "export * from '@/data/source';",
    ]) {
      expect(mockImports(line)).not.toEqual([]);
    }
    expect(mockImports("import { createMockFilesApi } from './files-api';")).toEqual([]);
  });
});

describe('the fixture responder stays out of the product', () => {
  test('only main.tsx reaches dev/, and only by a dynamic import in the demo mode', () => {
    const users = FILES.filter(({ path }) => path.startsWith('src/') && !path.startsWith('src/dev/') && !path.endsWith('.test.ts') && !path.endsWith('.test.tsx'))
      .filter(({ text }) => importsOf(text).some((target) => /(^|\/|@\/)dev\//.test(target)))
      .map(({ path }) => path);
    expect(users).toEqual(['src/main.tsx']);
    const main = FILES.find(({ path }) => path === 'src/main.tsx')?.text ?? '';
    expect(main).toContain("if (import.meta.env.MODE !== 'demo') return {};");
    expect(main).toMatch(/await import\('\.\/dev\/fixtures'\)/);
  });
});

/** What decoding `body` as the answer of `key` notes or refuses. */
function problems<K extends RouteKey>(key: K, body: unknown): readonly unknown[] {
  const spec: RouteSpec<K> = ROUTES[key];
  const decoded = decode(spec.answer, body);
  return decoded.ok ? decoded.notes : [decoded.reason];
}

describe('every scenario of fixtures/api/v1', () => {
  const isRoute = (name: string): name is RouteKey => Object.hasOwn(ROUTES, name);
  for (const name of scenarios()) {
    test(`${name}: each answer decodes through its route's guard without a note`, () => {
      const files = scenario(name);
      expect(Object.keys(files).length).toBeGreaterThan(0);
      for (const [file, body] of Object.entries(files)) {
        if (file.endsWith('.request')) continue; // what the console sends, not an answer
        const route = file.replace(/\.[^.]+$/, '');
        const key = isRoute(file) ? file : isRoute(route) ? route : undefined;
        if (key === undefined) continue; // `error`, an envelope
        expect(problems(key, body)).toEqual([]);
      }
    });
  }

  test('demo holds every read the console makes', () => {
    const files = Object.keys(scenario('demo'));
    for (const read of ['session', 'pulse', 'glance', 'offen', 'chat.channels', 'chat.messages', 'projects', 'deployments']) {
      expect(files).toContain(read);
    }
    expect(files.filter((f) => f.startsWith('monitoring.'))).not.toEqual([]);
  });
});
