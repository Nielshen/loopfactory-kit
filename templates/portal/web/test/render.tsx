import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import axe from 'axe-core';
import type { Clock } from '@/api/client';
import { clientError, type ApiError, type ApiErrorCode } from '@/api/errors';
import type { Session } from '@/api/gen';
import { decode, isRecord, session as sessionDecoder } from '@/api/guards';
import { Console } from '@/console';
import { createFixtureFetch, type FetchLike, type FixtureFiles } from '@/dev/fixture-fetch';
import { createRuntime, RuntimeProvider, type Runtime } from '@/runtime';
import { FilesProvider, type FilesSource } from '@/screens/files/source';
import { createMockFilesApi, mockUploader } from './files-api';

const FIXTURES = join(import.meta.dir, '../../fixtures/api/v1');
// Through the installed package: a portal that stands alone has it elsewhere.
const PROTOCOL = join(
  dirname(fileURLToPath(import.meta.resolve('@loopfactory/console-protocol/v1/ops.v1.json'))),
  'scenarios',
);

/** The BFF fixtures of a scenario, as the fixture responder reads them. */
export function scenario(name: string): Record<string, unknown> {
  const dir = join(FIXTURES, name);
  const files: Record<string, unknown> = {};
  for (const file of readdirSync(dir)) {
    if (file.endsWith('.json')) files[file.slice(0, -'.json'.length)] = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  }
  return files;
}

export function scenarios(): string[] {
  return readdirSync(FIXTURES);
}

interface Exchange {
  session?: string;
  reply: { value?: Record<string, unknown> };
}

function exchanges(path: string): Exchange[] {
  return JSON.parse(readFileSync(join(PROTOCOL, 'demo', path), 'utf8')).exchanges;
}

/** A session answer, decoded as the client would; a fixture it refuses fails the test. */
export function asSession(value: unknown): Session {
  const decoded = decode(sessionDecoder, value);
  if (!decoded.ok) throw new Error(`not a session: ${decoded.reason}`);
  return decoded.value;
}

export type DemoUser = 'mara' | 'jonas' | 'lea';

/**
 * The demo world as `user` sees it, from the protocol's demo scenario: the
 * session's roles and permissions, and the projects without the platform's
 * for everyone who does not run it.
 */
export function demoAccount(user: DemoUser): FixtureFiles {
  const base = scenario('demo')['session'];
  const reply = exchanges('identity/session.get.json').find((e) => e.session?.startsWith(`fx-demo-${user}`))?.reply.value;
  if (reply === undefined || !isRecord(base)) throw new Error(`no demo session for ${user}`);
  const session = asSession({ ...base, user: reply['user'], roles: reply['roles'], permissions: reply['permissions'] });
  if (session.roles.includes('platform-admin')) return { session };
  const projects = exchanges('delivery/projects.json').find((e) => e.session === undefined)?.reply.value;
  return { session, projects };
}

/** The demo session with `features` instead of its own. */
export function withFeatures(features: readonly string[], user: DemoUser = 'mara'): FixtureFiles {
  const account = demoAccount(user);
  return { ...account, session: { ...asSession(account['session']), features: [...features] } };
}

const runtimes = new Set<Runtime>();

/** Stops what the renders made; `setup.ts` calls it after each test. */
export function disposeRuntimes(): void {
  for (const runtime of runtimes) runtime.dispose();
  runtimes.clear();
}

export interface RenderOptions {
  /** The scenario of `fixtures/api/v1`; `demo` by default. */
  readonly scenario?: string;
  /** Files that replace the scenario's, such as another account's session. */
  readonly overrides?: FixtureFiles;
  /** A files source; the test double over the demo session by default. */
  readonly files?: FilesSource;
  /** Wraps the responder, to watch or change what crosses it. */
  readonly wrap?: (fetch: FetchLike) => FetchLike;
  /** The runtime's clock and randomness, for the poller's cadence. */
  readonly clock?: Clock;
  readonly random?: () => number;
}

/**
 * A clock that moves only when told: `advance(ms)` runs what fell due,
 * in order, and lets the promises they started settle in between.
 */
export function fakeClock(start = Date.parse('2026-12-18T10:00:00Z')) {
  let now = start;
  let next = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: Clock = {
    now: () => now,
    after(ms, run) {
      const id = (next += 1);
      timers.set(id, { at: now + ms, run });
      return () => timers.delete(id);
    },
  };
  async function advance(ms: number): Promise<void> {
    const until = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      timers.delete(due[0]);
      now = Math.max(now, due[1].at);
      due[1].run();
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    }
    now = until;
  }
  return { clock, advance };
}

/**
 * Renders the whole console at a path (`/projekte/shop`) on its one data
 * path: the client, the cache and `useResource` over the fixture responder.
 */
export function renderConsole(path: string = '/', options: RenderOptions = {}) {
  window.history.replaceState(null, '', path);
  const files = scenario(options.scenario ?? 'demo');
  const responder = createFixtureFetch({ files, ...(options.overrides ? { overrides: options.overrides } : {}) });
  const fetch = options.wrap ? options.wrap(responder) : responder;
  const runtime = createRuntime({ fetch, ...(options.clock ? { clock: options.clock } : {}), ...(options.random ? { random: options.random } : {}) });
  runtimes.add(runtime);
  const session = asSession(options.overrides?.['session'] ?? files['session']);
  const api = createMockFilesApi(session);
  const source = options.files ?? { files: api, uploader: mockUploader(api) };
  const view = render(
    <RuntimeProvider runtime={runtime}>
      <FilesProvider source={source}>
        <Console />
      </FilesProvider>
    </RuntimeProvider>,
  );
  return { ...view, runtime };
}

/**
 * Renders `ui` alone inside a runtime over the scenario's fixtures, for a
 * component that needs the runtime but not the console around it.
 */
export function renderInRuntime(ui: ReactElement, options: Omit<RenderOptions, 'files'> = {}) {
  const files = scenario(options.scenario ?? 'demo');
  const responder = createFixtureFetch({ files, ...(options.overrides ? { overrides: options.overrides } : {}) });
  const fetch = options.wrap ? options.wrap(responder) : responder;
  const runtime = createRuntime({ fetch, ...(options.clock ? { clock: options.clock } : {}), ...(options.random ? { random: options.random } : {}) });
  runtimes.add(runtime);
  const view = render(<RuntimeProvider runtime={runtime}>{ui}</RuntimeProvider>);
  return { ...view, runtime };
}

/** An error of `code`, as the client reports one the server answered with `requestId`. */
export function errorOf(code: ApiErrorCode, requestId: string | null = null): ApiError {
  return { ...clientError(code, code), requestId };
}

/** A gate in front of the responder: answers wait until `open()`. */
export function gated() {
  let release: () => void = () => {};
  let gate = new Promise<void>((resolve) => (release = resolve));
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) => {
      await gate;
      return fetch(url, init);
    };
  return {
    wrap,
    open: () => release(),
    close: () => {
      gate = new Promise<void>((resolve) => (release = resolve));
    },
  };
}

/** axe-core violations in the document. Contrast is held by the tokens' own test. */
export async function a11yViolations(): Promise<string[]> {
  const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

/**
 * `path` (no query) answers `status` with the error envelope while broken:
 * from the start, or from `breakNow()` on; `heal()` lets it through again.
 */
export function failing(path: string, status: number, code: string, options: { from?: 'start' | 'later' } = {}) {
  let broken = (options.from ?? 'start') === 'start';
  const wrap =
    (fetch: FetchLike): FetchLike =>
    async (url, init) =>
      broken && url.split('?')[0] === path
        ? new Response(JSON.stringify({ error: { code, message: 'upstream text', requestId: 'req-k6c' } }), {
            status,
            headers: { 'content-type': 'application/json' },
          })
        : fetch(url, init);
  return { wrap, breakNow: () => (broken = true), heal: () => (broken = false) };
}
