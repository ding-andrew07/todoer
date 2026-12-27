import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// A folder per run lets several go on side by side. Workers read this file too and must get the same one.
process.env.TODOER_E2E_OUT ??= join(tmpdir(), `todoer-e2e-results-${process.pid}`);

/** Screen tests: npx playwright test [file]. Every test starts its own server on a free port. */
export default defineConfig({
  testDir: 'packages/app/tests/e2e',
  // Not *.test.ts, which vitest would pick up.
  testMatch: '**/*.e2e.ts',
  globalSetup: './packages/app/tests/e2e/global-setup.ts',
  outputDir: process.env.TODOER_E2E_OUT,
  fullyParallel: true,
  workers: 4,
  timeout: 30_000,
  expect: { timeout: 5000 },
  reporter: 'line',
  use: {
    channel: 'chrome',
    headless: true,
    viewport: { width: 1280, height: 746 },
    // Not UTC, so mixing up local and UTC dates shows.
    timezoneId: 'America/New_York',
    locale: 'en-US',
    trace: 'retain-on-failure',
  },
});
