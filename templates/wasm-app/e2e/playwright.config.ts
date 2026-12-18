import { defineConfig } from '@playwright/test';
import { matrix, WIDTHS } from './harness.ts';

/**
 * The browser journeys, against the component under `wash dev`. Run them
 * through `bun run verify`, which starts the component, NATS and the
 * platform's part first. APP_URL points elsewhere; CHROMIUM_PATH names a
 * pinned Chromium headless shell, as CI installs it.
 */
const baseURL = process.env['APP_URL'] ?? 'http://127.0.0.1:8000';
const executablePath = process.env['CHROMIUM_PATH'];

export default defineConfig({
  outputDir: '../artifacts/verify/test-results',
  forbidOnly: true,
  retries: 0,
  workers: process.env['CI'] ? 2 : 4,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [['list'], ['json', { outputFile: '../artifacts/verify/playwright.json' }]],
  use: {
    baseURL,
    browserName: 'chromium',
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    ...matrix('journeys'),
    // Proves the guard: each planted fault must turn the first journey red.
    { name: 'planted', testDir: 'planted', use: WIDTHS.desktop },
  ],
});
