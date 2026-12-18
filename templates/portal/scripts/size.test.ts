import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUDGETS, initialScripts, main, measure, report, type Sizes } from './size';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Bytes gzip cannot shrink, so a file's gzip size is about its size. */
function noise(bytes: number): Uint8Array {
  const out = new Uint8Array(bytes);
  for (let at = 0; at < bytes; at += 65536) crypto.getRandomValues(out.subarray(at, Math.min(bytes, at + 65536)));
  return out;
}

interface Fixture {
  component?: number;
  initialJs?: number;
  lazyJs?: number;
  css?: number;
  fonts?: number;
}

/** A template root with a component and a dist of the given (incompressible) sizes. */
function root(sizes: Fixture = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'portal-size-'));
  dirs.push(dir);
  const put = (path: string, body: string | Uint8Array): void => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), body);
  };
  put('target/wasm32-wasip2/release/portal.wasm', noise(sizes.component ?? 1000));
  put(
    'web/dist/index.html',
    `<!doctype html><script src="/theme.js"></script><script type="module" crossorigin src="/assets/index-a1.js"></script>` +
      `<link href="/assets/vendor-b2.js" rel="modulepreload"><link rel="stylesheet" href="/assets/index-c3.css">`,
  );
  put('web/dist/theme.js', 'document.documentElement.dataset.theme = "light";');
  put('web/dist/assets/index-a1.js', noise(sizes.initialJs ?? 1000));
  put('web/dist/assets/vendor-b2.js', 'export {};');
  put('web/dist/assets/route-d4.js', noise(sizes.lazyJs ?? 500));
  put('web/dist/assets/index-c3.css', noise(sizes.css ?? 500));
  put('web/dist/fonts/a.woff2', noise(sizes.fonts ?? 500));
  return dir;
}

function run(dir: string, ...args: string[]): { code: number; out: string } {
  const lines: string[] = [];
  const code = main(args, dir, (line) => lines.push(line), {});
  return { code, out: lines.join('\n') };
}

test('index.html names the initial scripts: script src and modulepreload, in any attribute order', () => {
  const html =
    `<script src="/theme.js"></script><script type="module" src="./assets/a.js?v=1"></script>` +
    `<link rel="modulepreload" href="/assets/b.js"><link href="/assets/c.js" rel="preload modulepreload">` +
    `<link rel="stylesheet" href="/assets/d.css"><script>inline()</script>`;
  expect(initialScripts(html)).toEqual(['assets/a.js', 'assets/b.js', 'assets/c.js', 'theme.js']);
});

test('measure splits initial and lazy scripts and uses the stored gzip', () => {
  const dir = root({ initialJs: 2000, lazyJs: 3000, css: 700, fonts: 900, component: 1234 });
  const dist = join(dir, 'web/dist');
  writeFileSync(join(dist, 'assets/index-c3.css.gz'), new Uint8Array(42));
  const sizes = measure(join(dir, 'target/wasm32-wasip2/release/portal.wasm'), dist);
  expect(sizes.component).toBe(1234);
  expect(sizes.css).toBe(42);
  expect(sizes.fonts).toBe(900);
  // Random bytes grow a little under gzip; the scripts `index.html` loads count, the lazy one does not.
  expect(sizes.initialJs).toBeGreaterThan(2000);
  expect(sizes.initialJs).toBeLessThan(2200);
  expect(sizes.largestChunk).toBeGreaterThan(3000);
  expect(sizes.largestChunk).toBeLessThan(3100);
});

test('within the budgets it passes and prints each size with its change', () => {
  const dir = root({ component: 2000 });
  mkdirSync(join(dir, 'scripts'));
  writeFileSync(join(dir, 'scripts/size.json'), JSON.stringify({ component: 1500 }));
  const { code, out } = run(dir);
  expect(code).toBe(0);
  expect(out).toContain('component, release');
  expect(out).toContain('2,000 B');
  expect(out).toContain('+500 B (+33.3 %)');
  writeFileSync(join(dir, 'scripts/size.json'), JSON.stringify({ component: 2500 }));
  expect(run(dir).out).toContain('−500 B (−20.0 %)');
  expect(out).toContain('new');
  expect(out).not.toContain('OVER');
});

test.each([
  ['component', { component: 4 * 1024 * 1024 + 1 }, 'component, release'],
  ['initial JavaScript', { initialJs: 250_000 }, 'initial JavaScript, gzip'],
  ['a lazy chunk', { lazyJs: 60_000 }, 'largest lazy chunk, gzip'],
  ['CSS', { css: 30_000 }, 'CSS, gzip'],
  ['fonts', { fonts: 60_001 }, 'fonts'],
] as const)('over the hard limit for %s it fails', (_, fixture, label) => {
  const { code, out } = run(root(fixture));
  expect(code).toBe(1);
  expect(out).toContain(`over the hard limit: ${label}`);
  expect(out).toContain('OVER THE LIMIT');
});

test('over a target alone is reported, not failed', () => {
  const sizes: Sizes = { component: 2 * 1024 * 1024, initialJs: 160_000, largestChunk: 0, css: 0, fonts: 0 };
  const { over, text, markdown } = report(sizes);
  expect(over).toEqual([]);
  expect(text.match(/over target/g)?.length).toBe(2);
  expect(markdown).toContain('| component, release | 2,097,152 B (2.00 MiB) | new | 1.50 MiB | 4.00 MiB | over target |');
});

test('the hard limits are those of the plan', () => {
  expect(Object.fromEntries(BUDGETS.map((b) => [b.key, [b.hard, b.target]]))).toEqual({
    component: [4 * 1024 * 1024, 1.5 * 1024 * 1024],
    initialJs: [250_000, 150_000],
    largestChunk: [60_000, undefined],
    css: [30_000, undefined],
    fonts: [60_000, undefined],
  });
});

test('a missing component or frontend fails with what to build', () => {
  const dir = root();
  rmSync(join(dir, 'target'), { recursive: true });
  expect(run(dir)).toEqual({ code: 1, out: expect.stringContaining('build the component first') });
  const other = root();
  rmSync(join(other, 'web/dist/index.html'));
  expect(run(other)).toEqual({ code: 1, out: expect.stringContaining('bun run --cwd web build') });
});

test('--update writes the measured sizes as the baseline, and the summary gets the table', () => {
  const dir = root({ component: 3000 });
  mkdirSync(join(dir, 'scripts'));
  const summary = join(dir, 'summary.md');
  const lines: string[] = [];
  expect(main(['--update'], dir, (l) => lines.push(l), { GITHUB_STEP_SUMMARY: summary })).toBe(0);
  const baseline = JSON.parse(readFileSync(join(dir, 'scripts/size.json'), 'utf8')) as Sizes;
  expect(baseline.component).toBe(3000);
  expect(readFileSync(summary, 'utf8')).toContain('### Size budgets');
  expect(run(dir).out).toContain('±0 B');
});
