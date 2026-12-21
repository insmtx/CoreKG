import fs from 'node:fs';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';
import { createAnalyzer } from '../analyzer/visionAnalyzer.ts';
import {
  flushRuntimeDefects,
  registerPageContext,
  unregisterPageContext,
} from '../capture/checkpoint.ts';
import { PageCollector } from '../capture/collector.ts';
import { loadConfig } from '../config.ts';
import { testSlug } from '../utils/paths.ts';

export const test = base.extend<{ inspector: void }>({
  inspector: [
    async ({ page }, use, testInfo) => {
      const collector = new PageCollector(page);
      collector.attach();

      const config = loadConfig();
      const dir = config.artifactsDir;
      const slug = testSlug(testInfo.titlePath);
      const traceAbs = testInfo.outputPath('trace.zip');
      const traceRelativePath = path.relative(dir, traceAbs).split(path.sep).join('/');

      registerPageContext(page, {
        collector,
        artifactsDir: dir,
        testSlug: slug,
        testInfo,
        analyzer: createAnalyzer(config.ai),
        seenRuntime: new Set(),
        traceRelativePath,
        checkpointCounter: 0,
      });

      await use();

      try {
        await flushRuntimeDefects(page);
      } catch {
        // never mask the test result with teardown errors
      }
      try {
        const logsDir = path.join(dir, 'logs');
        fs.mkdirSync(logsDir, { recursive: true });
        fs.writeFileSync(
          path.join(logsDir, `${slug}.json`),
          `${JSON.stringify(
            {
              test: testInfo.titlePath,
              status: testInfo.status,
              expectedStatus: testInfo.expectedStatus,
              ...collector.snapshot(),
            },
            null,
            2,
          )}\n`,
          'utf8',
        );
      } catch {
        // logging is best-effort
      }
      collector.detach();
      unregisterPageContext(page);
    },
    { auto: true },
  ],
});

export { expect };
