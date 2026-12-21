import fs from 'node:fs';
import path from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import type { VisionAnalyzer } from '../analyzer/visionAnalyzer.ts';
import { analyzeRuntime } from '../analyzer/runtime.ts';
import { appendDefects } from '../reporter/defectStore.ts';
import type { Defect, DefectEvidence, PageEvidence } from '../types.ts';
import { artifactsDir } from '../config.ts';
import { moduleFromUrl } from '../utils/module.ts';
import { slugify, testSlug } from '../utils/paths.ts';
import { PageCollector } from './collector.ts';
import { collectDomSummary, emptyDomSummary } from './domSummary.ts';

export interface CheckpointOptions {
  name: string;
  expected: string[];
  module?: string;
  action?: string;
  steps?: string[];
  analyze?: boolean;
  screenshot?: boolean;
}

export interface CheckpointResult {
  name: string;
  defects: Defect[];
  deterministicDefects: Defect[];
  aiDefects: Defect[];
  aiSkipped: boolean;
  aiReason?: string;
  screenshotPath?: string;
  evidencePath?: string;
}

export interface PageContext {
  collector: PageCollector;
  artifactsDir: string;
  testSlug: string;
  testInfo?: TestInfo;
  analyzer?: VisionAnalyzer | null;
  seenRuntime: Set<string>;
  traceRelativePath?: string;
  checkpointCounter: number;
}

const contexts = new Map<Page, PageContext>();

export function registerPageContext(page: Page, context: PageContext): void {
  contexts.set(page, context);
}

export function unregisterPageContext(page: Page): void {
  contexts.delete(page);
}

export function validateCheckpointOptions(options: CheckpointOptions): void {
  if (!options || typeof options.name !== 'string' || !options.name.trim()) {
    throw new Error('aiCheckpoint requires a non-empty name');
  }
  if (
    !Array.isArray(options.expected) ||
    options.expected.length === 0 ||
    options.expected.some((item) => typeof item !== 'string' || !item.trim())
  ) {
    throw new Error('aiCheckpoint requires a non-empty expected list of strings');
  }
}

function baseEvidence(context: PageContext, screenshotRel?: string): DefectEvidence {
  const evidence: DefectEvidence = {};
  if (screenshotRel) evidence.screenshot = screenshotRel;
  if (context.traceRelativePath) evidence.trace = context.traceRelativePath;
  return evidence;
}

function stamp(defects: Defect[], context: PageContext, timestamp: string): Defect[] {
  return defects.map((defect) => ({
    ...defect,
    testSlug: context.testSlug,
    recordedAt: timestamp,
  }));
}

export async function flushRuntimeDefects(page: Page): Promise<Defect[]> {
  const context = contexts.get(page);
  if (!context) return [];

  const snapshot = context.collector.snapshot();
  const pageUrl = page.url();
  const evidence: PageEvidence = {
    pageUrl,
    title: '',
    expected: [],
    module: moduleFromUrl(pageUrl),
    steps: snapshot.actions.length > 0 ? snapshot.actions : [`打开页面 ${pageUrl}`],
    domSummary: emptyDomSummary(pageUrl),
    actions: snapshot.actions,
    console: snapshot.console,
    pageErrors: snapshot.pageErrors,
    network: snapshot.network,
    timestamp: new Date().toISOString(),
  };

  const fresh = analyzeRuntime(evidence).filter((defect) => {
    if (context.seenRuntime.has(defect.fingerprint)) return false;
    context.seenRuntime.add(defect.fingerprint);
    return true;
  });
  if (fresh.length === 0) return [];

  const sharedEvidence = baseEvidence(context);
  const stamped = stamp(
    fresh.map((defect) => ({ ...defect, evidence: { ...sharedEvidence } })),
    context,
    new Date().toISOString(),
  );
  appendDefects(stamped, context.artifactsDir);
  return stamped;
}

export async function aiCheckpoint(page: Page, options: CheckpointOptions): Promise<CheckpointResult> {
  validateCheckpointOptions(options);

  let context = contexts.get(page);
  if (!context) {
    const collector = new PageCollector(page);
    collector.attach();
    context = {
      collector,
      artifactsDir: artifactsDir(),
      testSlug: testSlug(['adhoc-checkpoint']),
      analyzer: null,
      seenRuntime: new Set(),
      checkpointCounter: 0,
    };
    contexts.set(page, context);
  }

  const recordedSteps = options.steps && options.steps.length > 0 ? options.steps : options.action ? [options.action] : [];
  for (const step of recordedSteps) context.collector.recordAction(step);

  const index = ++context.checkpointCounter;
  const stepName = `${String(index).padStart(2, '0')}-${slugify(options.name, 40)}`;
  const screenshotRel = `screenshots/${context.testSlug}/${stepName}.png`;
  const screenshotAbs = path.join(context.artifactsDir, screenshotRel);

  let screenshotPath: string | undefined;
  if (options.screenshot !== false) {
    try {
      fs.mkdirSync(path.dirname(screenshotAbs), { recursive: true });
      await page.screenshot({ path: screenshotAbs, fullPage: true });
      screenshotPath = screenshotAbs;
    } catch {
      screenshotPath = undefined;
    }
  }

  const domSummary = await collectDomSummary(page).catch(() => emptyDomSummary(page.url()));
  let ariaSnapshot: string | undefined;
  try {
    ariaSnapshot = await page.locator('body').ariaSnapshot();
    if (ariaSnapshot.length > 4000) ariaSnapshot = `${ariaSnapshot.slice(0, 4000)}…`;
  } catch {
    ariaSnapshot = undefined;
  }

  const snapshot = context.collector.snapshot();
  const timestamp = new Date().toISOString();
  const pageUrl = page.url();
  const steps =
    options.steps && options.steps.length > 0
      ? [...options.steps]
      : snapshot.actions.length > 0
        ? [...snapshot.actions]
        : [`打开页面 ${pageUrl}`, `检查「${options.name}」`];
  const evidence: PageEvidence = {
    checkpoint: options.name,
    pageUrl,
    title: domSummary.title,
    expected: options.expected,
    module: options.module ?? moduleFromUrl(pageUrl),
    action: options.action,
    steps,
    screenshotPath,
    domSummary,
    ariaSnapshot,
    actions: snapshot.actions,
    console: snapshot.console,
    pageErrors: snapshot.pageErrors,
    network: snapshot.network,
    timestamp,
  };

  const evidencePaths = baseEvidence(context, screenshotPath ? screenshotRel : undefined);
  const deterministic = analyzeRuntime(evidence).filter((defect) => {
    if (context.seenRuntime.has(defect.fingerprint)) return false;
    context.seenRuntime.add(defect.fingerprint);
    return true;
  });
  const stampedDeterministic = stamp(
    deterministic.map((defect) => ({ ...defect, evidence: { ...evidencePaths } })),
    context,
    timestamp,
  );
  if (stampedDeterministic.length > 0) appendDefects(stampedDeterministic, context.artifactsDir);

  let aiDefects: Defect[] = [];
  let aiSkipped = false;
  let aiReason: string | undefined;
  if (options.analyze !== false) {
    if (!context.analyzer) {
      aiSkipped = true;
      aiReason = 'AI provider not configured';
    } else {
      const result = await context.analyzer.analyze(evidence, {
        testSlug: context.testSlug,
        evidence: evidencePaths,
      });
      aiSkipped = Boolean(result.skipped);
      aiReason = result.reason;
      aiDefects = stamp(
        result.defects.map((defect) => ({
          ...defect,
          evidence: { ...evidencePaths, ...defect.evidence },
        })),
        context,
        timestamp,
      );
      if (aiDefects.length > 0) appendDefects(aiDefects, context.artifactsDir);
    }
  }

  if (context.testInfo) {
    try {
      await context.testInfo.attach(`${stepName}-evidence.json`, {
        body: Buffer.from(
          JSON.stringify(
            {
              evidence: { ...evidence, screenshotPath: screenshotRel },
              deterministicDefects: stampedDeterministic,
              aiDefects,
            },
            null,
            2,
          ),
        ),
        contentType: 'application/json',
      });
      if (screenshotPath) {
        await context.testInfo.attach(`${stepName}.png`, { path: screenshotPath, contentType: 'image/png' });
      }
    } catch {
      // report attachments are best-effort; raw defects/evidence files are authoritative
    }
  }

  const result: CheckpointResult = {
    name: options.name,
    defects: [...stampedDeterministic, ...aiDefects],
    deterministicDefects: stampedDeterministic,
    aiDefects,
    aiSkipped,
    screenshotPath: screenshotPath ? screenshotRel : undefined,
    evidencePath: screenshotPath ? screenshotRel : undefined,
  };
  if (aiReason) result.aiReason = aiReason;
  return result;
}
