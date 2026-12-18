import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { loadConfig } from './src/config.ts';

const config = loadConfig();

export default defineConfig({
  testDir: './tests/unit',
  testMatch: /.*\.test\.ts/,
  outputDir: path.join(config.artifactsDir, 'traces', 'unit'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: [['list']],
});
