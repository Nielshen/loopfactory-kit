import { defineConfig } from '@playwright/test';
import { matrix, WIDTHS } from './harness.ts';

/**
 * The console's browser journeys, one spec per acceptance criterion of the
 * console plan (section 8) and per extra journey of its section 6.3,
 * against the component under `wash dev` with the fake capabilities. Run
 * them through `bun run verify` (level 6), which starts nats-server and
 * `wash dev` first; `platform.setup.ts` starts the fake capabilities and
 * their login page. APP_URL points elsewhere; CHROMIUM_PATH names a pinned
 * Chromium headless shell, as CI installs it.
 *
 * The ARIA snapshots live in `aria/`; a missing one is written on a local
 * run and fails in CI. Change one on purpose with `--update-snapshots`.
 */
const baseURL = process.env['APP_URL'] ?? 'http://127.0.0.1:8000';
const executablePath = process.env['CHROMIUM_PATH'];

export default defineConfig({
  outputDir: '../artifacts/verify/test-results',
  forbidOnly: true,
  retries: 0,
  // One worker: the journeys share one organisation's Offen and chat in
  // the one NATS, so one that settles an item or posts would change what
  // another one sees.
  workers: 1,
  timeout: 60_000,
  expect: {
    timeout: 7_000,
    toMatchAriaSnapshot: { pathTemplate: '{testDir}/../aria/{arg}{ext}' },
  },
  updateSnapshots: process.env['CI'] ? 'none' : 'missing',
  globalSetup: './platform.setup.ts',
  reporter: [['list'], ['json', { outputFile: '../artifacts/verify/playwright.json' }]],
  use: {
    baseURL,
    browserName: 'chromium',
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    // The fake login page's certificate is self-signed.
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    ...matrix('journeys'),
    // Proves the guard on the console: each planted fault turns its journey red.
    { name: 'planted', testDir: 'planted', use: WIDTHS.desktop },
  ],
});
