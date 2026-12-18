import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { compressDist, files } from './compress';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dist(contents: Record<string, string | Uint8Array>): string {
  const dir = mkdtempSync(join(tmpdir(), 'portal-compress-'));
  dirs.push(dir);
  for (const [path, body] of Object.entries(contents)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}

const script = 'export const greeting = (name) => `Hallo, ${name}!`;\n'.repeat(200);
const style = 'body { color: var(--fg); }\n'.repeat(100);
const random = crypto.getRandomValues(new Uint8Array(4096));

test('text files get a gzip beside them that inflates to identical bytes', () => {
  const dir = dist({ 'assets/app-1.js': script, 'assets/app-1.css': style, 'theme.js': script });
  const done = compressDist(dir);
  expect(done.map((d) => d.path)).toEqual(['assets/app-1.css', 'assets/app-1.js', 'theme.js']);
  for (const { path, bytes, gzipBytes } of done) {
    const original = readFileSync(join(dir, path));
    const packed = readFileSync(join(dir, `${path}.gz`));
    expect(bytes).toBe(original.length);
    expect(gzipBytes).toBe(packed.length);
    expect(packed.length).toBeLessThan(original.length);
    expect(Buffer.from(gunzipSync(packed)).equals(original)).toBe(true);
  }
});

test('index.html, binary formats and files gzip does not shrink stay alone', () => {
  const dir = dist({
    'index.html': `<!doctype html>${script}`,
    'fonts/inter.woff2': random,
    'logo.png': random,
    'tiny.txt': 'x',
    'noise.json': random,
  });
  expect(compressDist(dir)).toEqual([]);
  expect(files(dir)).toEqual(['fonts/inter.woff2', 'index.html', 'logo.png', 'noise.json', 'tiny.txt']);
});

test('the output is reproducible and a second run changes nothing', () => {
  const dir = dist({ 'assets/app-1.js': script });
  compressDist(dir);
  const first = readFileSync(join(dir, 'assets/app-1.js.gz'));
  compressDist(dir);
  expect(readFileSync(join(dir, 'assets/app-1.js.gz')).equals(first)).toBe(true);
  expect(existsSync(join(dir, 'assets/app-1.js.gz.gz'))).toBe(false);
  // No modification time in the header (bytes 4 to 7).
  expect([...first.subarray(4, 8)]).toEqual([0, 0, 0, 0]);
});
