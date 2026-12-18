/**
 * Proves the fixture responder and the fixtures stay out of the product:
 * after `vite build` it reads every file of `dist/` and fails when one
 * holds a mark of them. The demo build (`build:demo`) runs it with
 * `--expect-fixtures`, the other way round, so the marks are known to
 * survive minification and the check can see them.
 *
 *   bun scripts/bundle-check.ts [dist] [--expect-fixtures]
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURE_MARK } from '../src/dev/fixture-fetch';
import { files } from './compress';

/** Strings only the responder or a fixture carries. */
export const MARKS: readonly string[] = [FIXTURE_MARK, 'fx-demo-build-1', 'fx-build-1'];

/** `<file>: <mark>` for every mark in a file below `dir`. */
export function findMarks(dir: string, marks: readonly string[] = MARKS): string[] {
  const found: string[] = [];
  for (const file of files(dir)) {
    const text = readFileSync(join(dir, file), 'latin1');
    for (const mark of marks) if (text.includes(mark)) found.push(`${file}: ${mark}`);
  }
  return found;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const expect = args.includes('--expect-fixtures');
  const dir = args.find((a) => !a.startsWith('--')) ?? 'dist';
  const found = findMarks(dir);
  if (expect) {
    // Every mark: the responder's own and the scenarios' builds.
    const missing = MARKS.filter((mark) => !found.some((f) => f.endsWith(`: ${mark}`)));
    if (missing.length > 0) {
      console.error(`bundle-check: the demo build in ${dir} lacks ${missing.join(', ')}; the check could not see a leak`);
      process.exit(1);
    }
    console.log(`bundle-check: the demo build in ${dir} holds the fixture responder, as it should`);
  } else if (found.length > 0) {
    console.error(`bundle-check: the product build in ${dir} holds the fixture responder or a fixture:\n  ${found.join('\n  ')}`);
    process.exit(1);
  } else {
    console.log(`bundle-check: no fixture responder and no fixture in ${dir}`);
  }
}
