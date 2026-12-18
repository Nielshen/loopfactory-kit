import { connectNats } from '@loopfactory/console-protocol/fake';
import { FIXTURE_NOW, type ScenarioName } from '@loopfactory/console-protocol/scenarios';
import type { BrowserContext, Page, TestInfo } from '@playwright/test';
import { expect, type FindingKind, test as guarded } from './guard.ts';
import { type Width, widthOf } from './harness.ts';

/**
 * The console's journeys: the guard (guard.ts), plus what every journey
 * needs of the console.
 *
 * - The hosted login is the fake login page (platform.setup.ts): its origin
 *   is allowed, everything else foreign is still a fault.
 * - Every page's clock starts at the fixtures' `FIXTURE_NOW` and runs on,
 *   so "vor 1 h" and "Heute" read the same on every run.
 */
export const test = guarded.extend<{ fresh: void }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from this pattern; it has none
  allowedOrigins: async ({}, use) => {
    const login = process.env['LOGIN_ORIGIN'];
    if (login === undefined) throw new Error('LOGIN_ORIGIN is not set: run the journeys with the global setup (e2e/platform.setup.ts)');
    await use([login]);
  },
  page: async ({ page }, use) => {
    await page.clock.install({ time: FIXTURE_NOW });
    await use(page);
  },
  // Before each journey: a fresh state, and the known findings let through.
  fresh: [
    async ({ guard }, use) => {
      for (const known of KNOWN) guard.allow(known.kind, known.pattern, known.why);
      await freshState();
      await use();
    },
    { auto: true },
  ],
});

/**
 * Every journey starts with no one's Offen settled and no send counted:
 * the component keeps each user's Offen actions under `offen.<org>.<user>`
 * and their read cursors and sends of the last minute under
 * `cursor.<org>.<user>`, in the bucket `chat-state` (src/chat/mod.rs). A
 * journey that failed before its Rückgängig must not leave its action to
 * the next, and the journeys together send more than the 30 a minute one
 * user may. The journeys play the platform's part here, as
 * scripts/platform.ts does.
 */
async function freshState(): Promise<void> {
  const nats = await connectNats(process.env['NATS_ADDRESS'] ?? '127.0.0.1:4222', 'portal-journeys', (line) => {
    console.error(`journeys: nats-server answered ${line}`);
  });
  try {
    for (const keys of ['offen', 'cursor']) {
      const reply = await nats.request('$JS.API.STREAM.PURGE.KV_chat-state', JSON.stringify({ filter: `$KV.chat-state.${keys}.>` }));
      const answer = JSON.parse(new TextDecoder().decode(reply.body)) as { success?: boolean };
      if (answer.success !== true) throw new Error(`purging ${keys}: ${JSON.stringify(answer)}`);
    }
  } finally {
    nats.close();
  }
}

/**
 * Faults the journeys found in screens that another task owns, let through
 * until it fixes them; each one stays visible as `excused` in
 * artifacts/verify/summary.json. Remove an entry with its fix.
 */
const KNOWN: { kind: FindingKind; pattern: RegExp; why: string }[] = [
  {
    // axe's label-content-name-mismatch, WCAG 2.5.3 Label in Name: the
    // visible text is not part of the accessible name, so a speech user
    // who says what they see is not understood.
    kind: 'axe',
    // Only on the elements named below: a new one still fails.
    pattern: /: label-content-name-mismatch \(serious\) at (?:(?:#radix-_r_\w+_|\.max-sm\\:rounded-full|\.jump|a\[aria-label="Offen in allen Projekten: \d+"\])(?:, |$))+$/,
    why: 'Label in Name (WCAG 2.5.3): the account button shows initials, "Gehe zu" shows other text, "Kanal wählen" shows the channel, Offen in the phone bar and in a channel shows a count; to be fixed in the shell and the screens, then removed here',
  },
];

export { expect };
export type { Finding, FindingKind } from './guard.ts';

/** The 401 every page load before the sign-in gets for its session: expected there. */
export const BEFORE_SIGN_IN = {
  pattern: /status of 401 \(Unauthorized\) at http:\/\/[^/]+\/api\/v1\//,
  why: 'before the sign-in, the session read is 401',
} as const;

export interface SignIn {
  /** Where the console should land: a path with its query and anchor. Default `/chat`. */
  to?: string;
  scenario?: ScenarioName;
  /** Faults for this session, such as `insight:timeout`. */
  fault?: string;
  /** The account's button on the login page; the scenario's first by default. */
  account?: RegExp;
}

/**
 * Signs in through `/auth/login` and the fake login page, as `account`
 * of the scenario, and waits until the console shows `to`.
 */
export async function signIn(page: Page, { to = '/chat', scenario = 'default', fault, account }: SignIn = {}): Promise<void> {
  const login = process.env['LOGIN_ORIGIN'] ?? '';
  await page.goto(`/auth/login?return_to=${encodeURIComponent(to)}`);
  await page.waitForURL((url) => url.origin === login);
  const authorize = new URL(page.url());
  authorize.searchParams.set('scenario', scenario);
  if (fault !== undefined) authorize.searchParams.set('fault', fault);
  await page.goto(authorize.href);
  const accounts = page.getByRole('group', { name: 'Anmelden als' }).getByRole('button');
  await (account === undefined ? accounts.first() : accounts.filter({ hasText: account })).click();
  await page.waitForURL((url) => url.origin !== login);
  await expect(page).toHaveURL(new URL(to, page.url()).href);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
}

/** Another tab of the same browser, signed in with the same cookie, its clock as the first's. */
export async function newTab(context: BrowserContext): Promise<Page> {
  const tab = await context.newPage();
  await tab.clock.install({ time: FIXTURE_NOW });
  return tab;
}

/** A message posted as the signed-in user, as the console's composer sends it. */
export async function post(page: Page, channel: string, text: string): Promise<{ id: string; seq: string }> {
  const response = await page.request.post(`/api/v1/chat/channels/${encodeURIComponent(channel)}/messages`, {
    headers: {
      'sec-fetch-site': 'same-origin',
      'x-lf-csrf': '1',
      'lf-user-initiated': '1',
      'idempotency-key': crypto.randomUUID(),
    },
    data: { text },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { id: string; seq: string };
}

/** Text no other run wrote: the chat keeps every run's messages. */
export const unique = (what: string): string => `${what} ${crypto.randomUUID().slice(0, 8)}`;

/** The width of the journey's project, for the ARIA snapshot's name. */
export const width = (testInfo: TestInfo): Width => widthOf(testInfo.project.name);

/** Waits until no read of the page is loading: no skeleton, no busy region. */
export async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
}
