import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIXTURE_MARK } from '../src/dev/fixture-fetch';
import { findMarks, MARKS } from './bundle-check';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dist(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-check-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

describe('bundle-check', () => {
  test('a clean build has no mark', () => {
    expect(findMarks(dist({ 'index.html': '<div id="root">', 'assets/index.js': 'fetch("/api/v1/session")' }))).toEqual([]);
  });

  test('finds the responder and a fixture, in any file, nested too', () => {
    const found = findMarks(dist({ 'assets/fixtures-x.js': `h.set("x-lf-fixture","${FIXTURE_MARK}")`, 'assets/deep/a.json': '{"build":"fx-demo-build-1"}' }));
    expect(found).toEqual([`assets/deep/a.json: fx-demo-build-1`, `assets/fixtures-x.js: ${FIXTURE_MARK}`]);
  });

  test('marks the responder and both scenarios’ builds', () => {
    expect(MARKS).toContain(FIXTURE_MARK);
    expect(MARKS.length).toBe(3);
  });
});
