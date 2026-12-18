import type { PlaywrightTestConfig } from '@playwright/test';
import type { JSONReport, JSONReportSuite } from '@playwright/test/reporter';

/**
 * What the templates' browser journeys share besides the guard: the matrix
 * every journey runs in, and the reading of Playwright's JSON report into
 * `artifacts/verify/summary.json`.
 *
 * The same file in every template of the kit (scripts/templates.test.ts
 * holds them equal): change them together.
 */

/** The plan's two widths: a phone and a laptop. */
export const WIDTHS = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true },
  desktop: { viewport: { width: 1280, height: 800 } },
} as const;

export type Width = keyof typeof WIDTHS;

export const THEMES = ['light', 'dark'] as const;

/** One project per width and theme, named `<width>-<theme>`, over the specs in `testDir`. */
export function matrix(testDir: string): NonNullable<PlaywrightTestConfig['projects']> {
  return Object.entries(WIDTHS).flatMap(([width, device]) =>
    THEMES.map((theme) => ({ name: `${width}-${theme}`, testDir, use: { ...device, colorScheme: theme } })),
  );
}

/** The width of a project of `matrix`, from its name. */
export function widthOf(project: string): Width {
  return project.startsWith('phone') ? 'phone' : 'desktop';
}

export interface Journey {
  title: string;
  project: string;
  ok: boolean;
  status: string;
  ms: number;
  browser: string | null;
  /** What the guard found and the test did not expect: empty when green. */
  findings: unknown;
  /** For a planted fault, what the guard found: the proof it turns red. */
  planted?: unknown;
  /** What the guard let through on purpose, each with its reason. */
  excused?: unknown;
  /** A known defect the journey is marked to fail on (`test.fail`): green while it fails. */
  knownDefect?: string;
}

/** The journeys of a Playwright JSON report, one per test and project. */
export function journeys(report: JSONReport): Journey[] {
  const all: Journey[] = [];
  const walk = (suite: JSONReportSuite): void => {
    for (const spec of suite.specs) {
      for (const result of spec.tests) {
        const last = result.results.at(-1);
        const attached = (name: string): unknown => {
          const body = last?.attachments.find((a) => a.name === name)?.body;
          return body === undefined ? undefined : (JSON.parse(Buffer.from(body, 'base64').toString('utf8')) as unknown);
        };
        const planted = attached('planted.json');
        const excused = attached('excused.json');
        const browser = result.annotations.find((a) => a.type === 'browser')?.description;
        const knownDefect = result.annotations.find((a) => a.type === 'fail')?.description;
        all.push({
          title: spec.title,
          project: result.projectName,
          // Per project: `spec.ok` is false for all projects if one failed.
          ok: result.status === 'expected' || result.status === 'flaky',
          status: last?.status ?? 'not run',
          ms: last?.duration ?? 0,
          browser: browser ?? null,
          findings: attached('findings.json') ?? null,
          ...(planted === undefined ? {} : { planted }),
          ...(excused === undefined ? {} : { excused }),
          ...(knownDefect === undefined ? {} : { knownDefect }),
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites) walk(suite);
  return all;
}

export interface Criterion {
  /** Every journey of it passed, in every project: the gate. */
  ok: boolean;
  /**
   * Passed with no axe finding or CSP report let through (`guard.allow`):
   * a criterion that passes only because such findings were excused is
   * not proven. A console error a journey causes on purpose (a refused
   * read before the sign-in, a cut connection) does not count.
   */
  proven: boolean;
  /** The axe findings and CSP reports its journeys let through, each named in `excused`. */
  excused: number;
  /** The journeys that prove it, one per project. */
  journeys: number;
  ms: number;
}

/**
 * Each acceptance criterion a journey's title names (`AC-7: …`), green
 * when every journey of it is, in every project, and proven when none of
 * them needed an axe finding or CSP report excused.
 */
export function criteria(ran: Journey[]): Record<string, Criterion> {
  const out: Record<string, Criterion> = {};
  for (const journey of ran) {
    const id = /^(AC-\d+)\b/.exec(journey.title)?.[1];
    if (id === undefined) continue;
    const seen = out[id] ?? { ok: true, proven: true, excused: 0, journeys: 0, ms: 0 };
    const findings: unknown[] = Array.isArray(journey.excused) ? journey.excused : [];
    const excused = seen.excused + findings.filter((f) => typeof f === 'object' && f !== null && 'kind' in f && (f.kind === 'axe' || f.kind === 'csp')).length;
    const ok = seen.ok && journey.ok;
    out[id] = { ok, proven: ok && excused === 0, excused, journeys: seen.journeys + 1, ms: seen.ms + journey.ms };
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => Number(a.slice(3)) - Number(b.slice(3))));
}
