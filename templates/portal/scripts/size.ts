/**
 * The size budgets: measures the release component and the built
 * frontend, prints each size with its change against the committed
 * baseline (`scripts/size.json`), and exits 1 when one is over its hard
 * limit. A size over its target alone is reported, not failed.
 * `test/smoke.sh` runs it after the release build; in CI the table also
 * goes to the job summary.
 *
 *   bun scripts/size.ts [--component <wasm>] [--dist <dir>] [--baseline <json>] [--update]
 *
 * `--update` writes the measured sizes as the new baseline; commit it with
 * the change that moved them. Compressed sizes are those of the `.gz`
 * files `web/scripts/compress.ts` wrote, which is what the component
 * serves, or of a fresh gzip where there is none.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { constants, gzipSync } from 'node:zlib';

const KB = 1000;
const MiB = 1024 * 1024;

export type Key = 'component' | 'initialJs' | 'largestChunk' | 'css' | 'fonts';
export type Sizes = Record<Key, number>;

export interface Budget {
  key: Key;
  label: string;
  /** Over it, the script fails. */
  hard: number;
  /** Over it, the script says so. */
  target?: number;
}

/**
 * The budgets. Starting values: the first real measurements replace the
 * targets. The request body (64 KiB) and the page size of messages are
 * enforced where they are served, not here.
 */
export const BUDGETS: readonly Budget[] = [
  { key: 'component', label: 'component, release', hard: 4 * MiB, target: 1.5 * MiB },
  { key: 'initialJs', label: 'initial JavaScript, gzip', hard: 250 * KB, target: 150 * KB },
  { key: 'largestChunk', label: 'largest lazy chunk, gzip', hard: 60 * KB },
  { key: 'css', label: 'CSS, gzip', hard: 30 * KB },
  { key: 'fonts', label: 'fonts', hard: 60 * KB },
];

const FONT = /\.(?:woff2?|ttf|otf)$/i;
const SCRIPT = /\.m?js$/i;

function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(relative(dir, full).split('\\').join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

/** What the component serves a gzip client: the stored `.gz`, else a fresh gzip. */
function gzipSize(dist: string, path: string): number {
  const stored = join(dist, `${path}.gz`);
  if (existsSync(stored)) return statSync(stored).size;
  const bytes = readFileSync(join(dist, path));
  return gzipSync(bytes, { level: constants.Z_BEST_COMPRESSION }).length;
}

/** The scripts `index.html` loads at once: `<script src>` and `<link rel="modulepreload">`. */
export function initialScripts(html: string): string[] {
  const paths = new Set<string>();
  for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
    const src = /\ssrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (src !== undefined) paths.add(src);
  }
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = /\srel\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? '';
    const href = /\shref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (href !== undefined && rel.split(/\s+/).includes('modulepreload')) paths.add(href);
  }
  return [...paths].map((p) => p.replace(/^\.?\//, '').split(/[?#]/)[0] ?? p).sort();
}

export function measure(component: string, dist: string): Sizes {
  if (!existsSync(component)) throw new Error(`${component} is missing: build the component first (wash build)`);
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`${dist}/index.html is missing: run bun run --cwd web build`);
  const all = files(dist).filter((p) => !p.endsWith('.gz'));
  const initial = new Set(initialScripts(readFileSync(join(dist, 'index.html'), 'utf8')));
  for (const path of initial) {
    if (!all.includes(path)) throw new Error(`index.html loads ${path}, which is not in ${dist}`);
  }
  const sum = (paths: string[], size: (p: string) => number): number => paths.reduce((n, p) => n + size(p), 0);
  const lazy = all.filter((p) => SCRIPT.test(p) && !initial.has(p)).map((p) => gzipSize(dist, p));
  return {
    component: statSync(component).size,
    initialJs: sum([...initial], (p) => gzipSize(dist, p)),
    largestChunk: Math.max(0, ...lazy),
    css: sum(all.filter((p) => p.endsWith('.css')), (p) => gzipSize(dist, p)),
    fonts: sum(all.filter((p) => FONT.test(p)), (p) => statSync(join(dist, p)).size),
  };
}

function human(bytes: number, budget: Budget): string {
  return budget.hard >= MiB ? `${(bytes / MiB).toFixed(2)} MiB` : `${(bytes / KB).toFixed(1)} kB`;
}

function change(now: number, before: number | undefined): string {
  if (before === undefined) return 'new';
  const delta = now - before;
  if (delta === 0) return '±0 B';
  const sign = delta > 0 ? '+' : '−';
  const percent = before === 0 ? '' : ` (${sign}${Math.abs((delta / before) * 100).toFixed(1)} %)`;
  return `${sign}${Math.abs(delta).toLocaleString('en')} B${percent}`;
}

export interface Report {
  /** The table, for a terminal. */
  text: string;
  /** The same table as Markdown, for a job summary. */
  markdown: string;
  /** Labels over their hard limit. */
  over: string[];
}

export function report(sizes: Sizes, baseline: Partial<Sizes> = {}): Report {
  const rows = BUDGETS.map((budget) => {
    const now = sizes[budget.key];
    const status =
      now > budget.hard ? 'OVER THE LIMIT' : budget.target !== undefined && now > budget.target ? 'over target' : 'ok';
    return {
      budget,
      cells: [
        budget.label,
        `${now.toLocaleString('en')} B (${human(now, budget)})`,
        change(now, baseline[budget.key]),
        budget.target === undefined ? '' : human(budget.target, budget),
        human(budget.hard, budget),
        status,
      ],
      over: now > budget.hard,
    };
  });
  const head = ['part', 'size', 'change', 'target', 'hard limit', ''];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r.cells[i] ?? '').length)));
  const line = (cells: string[]): string =>
    cells
      .map((c, i) => c.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd();
  const md = (cells: string[]): string => `| ${cells.join(' | ')} |`;
  return {
    text: [line(head), ...rows.map((r) => line(r.cells))].join('\n'),
    markdown: [
      '### Size budgets',
      '',
      md(head),
      md(head.map(() => '---')),
      ...rows.map((r) => md(r.cells)),
      '',
    ].join('\n'),
    over: rows.filter((r) => r.over).map((r) => r.budget.label),
  };
}

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

/** Runs the script; returns the exit code. */
export function main(
  args: string[],
  root: string,
  write: (line: string) => void = console.log,
  env: Record<string, string | undefined> = process.env,
): number {
  const component = option(args, '--component') ?? join(root, 'target/wasm32-wasip2/release/portal.wasm');
  const dist = option(args, '--dist') ?? join(root, 'web/dist');
  const baselinePath = option(args, '--baseline') ?? join(root, 'scripts/size.json');
  let sizes: Sizes;
  try {
    sizes = measure(component, dist);
  } catch (error) {
    write(`size: ${(error as Error).message}`);
    return 1;
  }
  const baseline = existsSync(baselinePath) ? (JSON.parse(readFileSync(baselinePath, 'utf8')) as Partial<Sizes>) : {};
  const { text, markdown, over } = report(sizes, baseline);
  write(text);
  const summary = env.GITHUB_STEP_SUMMARY;
  if (summary !== undefined && summary !== '') writeFileSync(summary, `${markdown}\n`, { flag: 'a' });
  if (args.includes('--update')) {
    writeFileSync(baselinePath, `${JSON.stringify(sizes, null, 2)}\n`);
    write(`size: baseline written to ${baselinePath}`);
  }
  if (over.length > 0) {
    write(`size: over the hard limit: ${over.join(', ')}`);
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2), join(import.meta.dir, '..')));
}
