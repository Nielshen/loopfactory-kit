import { defineConfig, type PlaywrightTestConfig } from '@playwright/test';

/**
 * The browser journeys, against the component under `wash dev`. Run them
 * through `bun run verify`, which starts the component, NATS and the
 * platform's part first. APP_URL points elsewhere; CHROMIUM_PATH names a
 * pinned Chromium headless shell, as CI installs it.
 */
const baseURL = process.env['APP_URL'] ?? 'http://127.0.0.1:8000';
const executablePath = process.env['CHROMIUM_PATH'];

const widths = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true },
  desktop: { viewport: { width: 1280, height: 800 } },
} as const;
const themes = ['light', 'dark'] as const;

const projects: PlaywrightTestConfig['projects'] = Object.entries(widths).flatMap(([width, device]) =>
  themes.map((theme) => ({
    name: `${width}-${theme}`,
    testDir: 'journeys',
    use: { ...device, colorScheme: theme },
  })),
);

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
    ...projects,
    // Proves the guard: each planted fault must turn the first journey red.
    { name: 'planted', testDir: 'planted', use: widths.desktop },
  ],
});
