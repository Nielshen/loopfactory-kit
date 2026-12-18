import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * Every journey runs under a guard. The test fails, after its own steps,
 * if the guard found anything:
 *
 * - `axe`: a WCAG 2.2 A or AA violation, at each `guard.axe()` call;
 * - `csp`: a content security policy violation (the browser's
 *   `securitypolicyviolation` event, the same report a `report-to`
 *   endpoint would get);
 * - `console`: a console error or an uncaught exception;
 * - `foreign-request`: a request or WebSocket to another origin than the
 *   app's and the `allowedOrigins` a journey reaches on purpose, such as
 *   a hosted login page.
 *
 * The guard watches the whole browser context, so a second tab is guarded
 * too; a browser context of the test's own, such as a colleague's, is
 * guarded after `guard.watch(context)`. A test that expects findings takes them with `guard.take()`; one
 * that expects a console error, such as the 401 before a sign-in, names it
 * with `guard.allow()`. What `allow` lets through is not lost: it is
 * attached to the test as `excused.json` and lands in the summary.
 *
 * The same file in every template of the kit (scripts/templates.test.ts
 * holds them equal): change them together.
 */
export type FindingKind = 'axe' | 'csp' | 'console' | 'foreign-request';

export interface Finding {
  kind: FindingKind;
  detail: string;
}

/** The plan's bar: WCAG 2.2 AA. */
const wcag = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

export class Guard {
  private found: Finding[] = [];
  private allowed: { kind: FindingKind; pattern: RegExp; why: string }[] = [];
  /** The findings `allow` let through, each with its reason. */
  readonly excused: (Finding & { why: string })[] = [];

  constructor(
    private readonly page: Page,
    private readonly allowedOrigin: (url: string) => boolean = () => false,
  ) {}

  /** Guards `context` too: a browser context the test made itself. */
  async watch(context: BrowserContext): Promise<void> {
    await watch(context, this, this.allowedOrigin);
  }

  record(finding: Finding): void {
    const allowed = this.allowed.find((a) => a.kind === finding.kind && a.pattern.test(finding.detail));
    if (allowed === undefined) this.found.push(finding);
    else this.excused.push({ ...finding, why: allowed.why });
  }

  /** From now on, a finding of `kind` whose detail matches `pattern` is expected, for the reason `why`. */
  allow(kind: FindingKind, pattern: RegExp, why: string): void {
    this.allowed.push({ kind, pattern, why });
  }

  /** Runs axe on `page` (the test's page by default) as it is now; `step` names the state. */
  async axe(step: string, page: Page = this.page): Promise<void> {
    const result = await new AxeBuilder({ page }).withTags(wcag).analyze();
    for (const violation of result.violations) {
      const where = violation.nodes.map((node) => node.target.join(' ')).join(', ');
      this.record({ kind: 'axe', detail: `${step}: ${violation.id} (${violation.impact ?? 'unknown'}) at ${where}` });
    }
  }

  /** The findings so far; the guard starts empty again. */
  take(): Finding[] {
    const found = this.found;
    this.found = [];
    return found;
  }
}

declare global {
  interface Window {
    lfCspViolation?: (detail: string) => Promise<void>;
  }
}

const web = new Set(['http:', 'https:', 'ws:', 'wss:']);

/** Puts the guard's listeners on every page of `context`, the later ones too. */
async function watch(context: BrowserContext, guard: Guard, allowed: (url: string) => boolean): Promise<void> {
  // Bindings and init scripts come through the DevTools protocol, so the
  // page's own CSP does not block them.
  await context.exposeBinding('lfCspViolation', (_source, detail: string) => guard.record({ kind: 'csp', detail }));
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const blocked = event.blockedURI === '' ? 'inline' : event.blockedURI;
      void window.lfCspViolation?.(`${event.effectiveDirective} blocked ${blocked} at ${event.sourceFile}:${event.lineNumber}`);
    });
  });
  context.on('console', (message) => {
    if (message.type() !== 'error') return;
    const at = message.location().url;
    guard.record({ kind: 'console', detail: at === '' ? message.text() : `${message.text()} at ${at}` });
  });
  context.on('weberror', (error) => guard.record({ kind: 'console', detail: `uncaught: ${error.error().message}` }));
  const foreign = (url: string): boolean => web.has(new URL(url).protocol) && !allowed(url);
  // Recorded, then stopped: a test never reaches another origin.
  await context.route(
    (url) => foreign(url.href),
    (route) => route.abort('blockedbyclient'),
  );
  context.on('request', (request) => {
    if (foreign(request.url())) guard.record({ kind: 'foreign-request', detail: `${request.method()} ${request.url()}` });
  });
  const sockets = (page: Page) =>
    page.on('websocket', (socket) => {
      if (foreign(socket.url())) guard.record({ kind: 'foreign-request', detail: `WebSocket ${socket.url()}` });
    });
  for (const page of context.pages()) sockets(page);
  context.on('page', sockets);
}

export const test = base.extend<{ guard: Guard; allowedOrigins: string[] }>({
  /** Origins besides the app's that a journey reaches on purpose. */
  allowedOrigins: [[], { option: true }],
  guard: [
    async ({ page, context, baseURL, browser, allowedOrigins }, use, testInfo) => {
      const app = new URL(baseURL ?? 'http://127.0.0.1:8000').origin;
      const origins = new Set([app, app.replace(/^http/, 'ws'), ...allowedOrigins.map((o) => new URL(o).origin)]);
      const guard = new Guard(page, (url) => origins.has(new URL(url).origin));
      testInfo.annotations.push({ type: 'browser', description: `${browser.browserType().name()} ${browser.version()}` });
      await guard.watch(context);

      await use(guard);

      const left = guard.take();
      await testInfo.attach('findings.json', { body: JSON.stringify(left, null, 2), contentType: 'application/json' });
      if (guard.excused.length > 0) {
        await testInfo.attach('excused.json', { body: JSON.stringify(guard.excused, null, 2), contentType: 'application/json' });
      }
      expect(left, 'the guard found axe, CSP, console or foreign-origin faults').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
