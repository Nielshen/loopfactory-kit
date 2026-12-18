import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';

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
 *   app's.
 *
 * A test that expects findings takes them with `guard.take()`.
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

  constructor(private readonly page: Page) {}

  record(finding: Finding): void {
    this.found.push(finding);
  }

  /** Runs axe on the page as it is now; `step` names the state. */
  async axe(step: string): Promise<void> {
    const result = await new AxeBuilder({ page: this.page }).withTags(wcag).analyze();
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

export const test = base.extend<{ guard: Guard }>({
  guard: [
    async ({ page, baseURL, browser }, use, testInfo) => {
      const origin = new URL(baseURL ?? 'http://127.0.0.1:8000').origin;
      const guard = new Guard(page);
      testInfo.annotations.push({ type: 'browser', description: `${browser.browserType().name()} ${browser.version()}` });

      // Bindings and init scripts come through the DevTools protocol, so the
      // page's own CSP does not block them.
      await page.exposeBinding('lfCspViolation', (_source, detail: string) => guard.record({ kind: 'csp', detail }));
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          const blocked = event.blockedURI === '' ? 'inline' : event.blockedURI;
          void window.lfCspViolation?.(`${event.effectiveDirective} blocked ${blocked} at ${event.sourceFile}:${event.lineNumber}`);
        });
      });

      page.on('console', (message) => {
        if (message.type() === 'error') guard.record({ kind: 'console', detail: message.text() });
      });
      page.on('pageerror', (error) => guard.record({ kind: 'console', detail: `uncaught: ${error.message}` }));
      const foreign = (url: string): boolean => {
        const parsed = new URL(url);
        const sameOrigin = parsed.origin === origin || parsed.origin === origin.replace(/^http/, 'ws');
        return web.has(parsed.protocol) && !sameOrigin;
      };
      // Recorded, then stopped: a test never reaches another origin.
      await page.context().route(
        (url) => foreign(url.href),
        (route) => route.abort('blockedbyclient'),
      );
      page.context().on('request', (request) => {
        if (foreign(request.url())) guard.record({ kind: 'foreign-request', detail: `${request.method()} ${request.url()}` });
      });
      page.on('websocket', (socket) => {
        if (foreign(socket.url())) guard.record({ kind: 'foreign-request', detail: `WebSocket ${socket.url()}` });
      });

      await use(guard);

      const left = guard.take();
      await testInfo.attach('findings.json', { body: JSON.stringify(left, null, 2), contentType: 'application/json' });
      expect(left, 'the guard found axe, CSP, console or foreign-origin faults').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
