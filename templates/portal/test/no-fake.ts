/**
 * Proves the fake capabilities stay out of the product: the built
 * component and the web build it embeds hold no mark of the fake and no
 * handling of `?fault=` or `?scenario=`.
 *
 *   bun test/no-fake.ts <component.wasm> <web/dist>…
 *
 * The marks are first found in the fake's own sources, so a renamed mark
 * fails here instead of passing unseen. The component embeds web/dist
 * gzip-compressed, so web/dist is scanned as files, uncompressed.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAKE_MARK } from '@loopfactory/console-protocol/fake';

/**
 * What only the fake carries: its mark, its id prefixes, its login page,
 * and the words of its two parameters (`fault` other than in `default`,
 * `scenario`, in any case), which no product code has a reason to name. Strict
 * on purpose: a product word such as `faulty` fails too; rename it.
 */
export const MARKS: readonly (string | RegExp)[] = [FAKE_MARK, 'fk-login-', 'fk-code-', 'Test-Anmeldung', /(?<!de)fault/i, /scenario/i];

const label = (mark: string | RegExp) => (typeof mark === 'string' ? mark : String(mark));

function walk(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => walk(join(path, entry.name)));
}

/** `<file>: <mark>` for each mark in each file under `paths`. */
export function findMarks(paths: readonly string[], marks: readonly (string | RegExp)[] = MARKS): string[] {
  const found: string[] = [];
  for (const file of paths.flatMap(walk)) {
    const text = readFileSync(file, 'latin1');
    for (const mark of marks) {
      const at = typeof mark === 'string' ? text.indexOf(mark) : text.search(mark);
      if (at >= 0) found.push(`${file}: ${label(mark)} at ${JSON.stringify(text.slice(Math.max(0, at - 30), at + 40))}`);
    }
  }
  return found;
}

if (import.meta.main) {
  const targets = process.argv.slice(2);
  if (targets.length === 0) {
    console.error('usage: bun test/no-fake.ts <component.wasm> <web/dist>…');
    process.exit(2);
  }
  // The fake's sources: every mark must be there, or the check is blind.
  const fakeDir = dirname(fileURLToPath(import.meta.resolve('@loopfactory/console-protocol/fake')));
  const inFake = findMarks([fakeDir]);
  const blind = MARKS.map(label).filter((mark) => !inFake.some((line) => line.includes(`: ${mark} at `)));
  if (blind.length > 0) {
    console.error(`no-fake: the fake's sources lack ${blind.join(', ')}; the check could not see it ship`);
    process.exit(1);
  }
  const found = findMarks(targets);
  if (found.length > 0) {
    console.error(`no-fake: the product holds the fake capabilities:\n  ${found.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`no-fake: no fake capability and no ?fault= or ?scenario= handling in ${targets.join(', ')}`);
}
