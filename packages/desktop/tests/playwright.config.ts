import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

process.env.TODOER_DESKTOP_OUT ??= mkdtempSync(join(tmpdir(), 'todoer-desktop-e2e-'));
process.on('exit', () => {
  if (process.env.TEST_WORKER_INDEX === undefined) rmSync(process.env.TODOER_DESKTOP_OUT!, { recursive: true, force: true });
});

/** npm run e2e -w packages/desktop. Starts the real desktop app, with data in a temporary folder. */
export default defineConfig({
  testDir: '.',
  testMatch: '*.e2e.ts',
  outputDir: join(process.env.TODOER_DESKTOP_OUT, 'results'),
  globalSetup: './global-setup.ts',
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: 'line',
});
