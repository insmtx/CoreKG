import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { loadConfig } from './src/config.ts';

const initial = loadConfig();
process.env.AI_TEST_RUN_ID ??= initial.runId;
const config = initial;

export default defineConfig({
  testDir: './tests/scenarios',
  testMatch: /.*\.spec\.ts/,
  outputDir: path.join(config.artifactsDir, 'traces'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: path.join(config.artifactsDir, 'reports', 'html'), open: 'never' }],
    ['./src/reporter/inspectorReporter.ts'],
  ],
  use: {
    baseURL: config.target.baseURL,
    storageState: config.target.storageState,
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
