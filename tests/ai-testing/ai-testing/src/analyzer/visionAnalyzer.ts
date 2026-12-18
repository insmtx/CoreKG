import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Defect, DefectEvidence, PageEvidence } from '../types.ts';
import { serializeDomSummary } from '../capture/domSummary.ts';
import { loadConfig, type InspectorConfig } from '../config.ts';
import { OpenAICompatibleProvider, type VisionProvider } from '../providers/openaiCompatible.ts';
import { normalizeModelDefects, parseModelResponse } from './normalize.ts';
import { moduleFromUrl } from '../utils/module.ts';

export interface VisionAnalyzerResult {
  defects: Defect[];
  skipped?: boolean;
  reason?: string;
}

export interface VisionAnalyzeOptions {
  testSlug?: string;
  evidence?: DefectEvidence;
}

const promptPath = fileURLToPath(new URL('../../prompts/analyze.md', import.meta.url));
let cachedPrompt: string | undefined;

function loadPrompt(): string {
  if (cachedPrompt === undefined) {
    cachedPrompt = fs.readFileSync(promptPath, 'utf8');
  }
  return cachedPrompt;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function pagePath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname || '/'}${parsed.search}`;
  } catch {
    return url;
  }
}

function formatLogs(evidence: PageEvidence): string {
  const lines: string[] = [];
  if (evidence.console.length > 0) {
    lines.push(`Console (${evidence.console.length}):`);
    for (const entry of evidence.console.slice(-15)) {
      lines.push(`- [${entry.type}] ${truncate(entry.text, 200)}`);
    }
  }
  if (evidence.pageErrors.length > 0) {
    lines.push(`Page errors (${evidence.pageErrors.length}):`);
    for (const error of evidence.pageErrors.slice(-10)) lines.push(`- ${truncate(error, 200)}`);
  }
  if (evidence.network.length > 0) {
    lines.push(`Network (${evidence.network.length}):`);
    for (const entry of evidence.network.slice(-30)) {
      if (entry.kind === 'response') {
        lines.push(`- ${entry.method} ${truncate(entry.url, 160)} -> ${entry.status}`);
      } else {
        lines.push(`- ${entry.method} ${truncate(entry.url, 160)} FAILED ${truncate(entry.error ?? '', 120)}`);
      }
    }
  }
  return lines.length > 0 ? lines.join('\n') : '(no console/network events)';
}

function buildPrompt(evidence: PageEvidence): string {
  return loadPrompt()
    .replaceAll('{{page}}', evidence.pageUrl)
    .replaceAll('{{checkpoint}}', evidence.checkpoint ?? '(unspecified)')
    .replaceAll('{{expected}}', evidence.expected.map((item, index) => `${index + 1}. ${item}`).join('\n'))
    .replaceAll('{{module}}', evidence.module ?? moduleFromUrl(evidence.pageUrl))
    .replaceAll('{{action}}', evidence.action ?? '(none)')
    .replaceAll('{{actions}}', evidence.actions.length > 0 ? evidence.actions.join('\n') : '(none)')
    .replaceAll('{{dom}}', serializeDomSummary(evidence.domSummary))
    .replaceAll('{{aria}}', truncate(evidence.ariaSnapshot ?? '(not captured)', 4000))
    .replaceAll('{{logs}}', formatLogs(evidence));
}

function loadImageDataUrl(screenshotPath?: string): string | undefined {
  if (!screenshotPath) return undefined;
  try {
    const ext = path.extname(screenshotPath).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    const base64 = fs.readFileSync(screenshotPath).toString('base64');
    return `data:${mime};base64,${base64}`;
  } catch {
    return undefined;
  }
}

export class VisionAnalyzer {
  private readonly provider: VisionProvider | null;

  constructor(provider: VisionProvider | null | undefined) {
    this.provider = provider ?? null;
  }

  async analyze(evidence: PageEvidence, options: VisionAnalyzeOptions = {}): Promise<VisionAnalyzerResult> {
    if (!this.provider) {
      return { defects: [], skipped: true, reason: 'AI provider not configured' };
    }
    if (evidence.expected.length === 0) {
      return { defects: [], skipped: true, reason: 'expected checklist is empty' };
    }

    try {
      const text = await this.provider.complete({
        prompt: buildPrompt(evidence),
        imageDataUrl: loadImageDataUrl(evidence.screenshotPath),
      });
      const rawItems = parseModelResponse(text);
      const actionSteps = evidence.steps && evidence.steps.length > 0 ? evidence.steps : evidence.actions;
      const steps = actionSteps.length > 0 ? actionSteps : evidence.checkpoint ? [`检查「${evidence.checkpoint}」`] : [];
      const defects = normalizeModelDefects(rawItems, {
        page: pagePath(evidence.pageUrl),
        module: evidence.module ?? moduleFromUrl(evidence.pageUrl),
        step: evidence.action ?? evidence.checkpoint ?? '',
        steps,
        evidence: options.evidence ?? (evidence.screenshotPath ? { screenshot: evidence.screenshotPath } : {}),
      });
      return { defects };
    } catch (error) {
      return {
        defects: [],
        skipped: true,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

export function createAnalyzer(ai: InspectorConfig['ai']): VisionAnalyzer {
  if (!ai.apiKey || !ai.model) return new VisionAnalyzer(null);
  const provider = new OpenAICompatibleProvider({
    baseURL: ai.baseURL,
    apiKey: ai.apiKey,
    model: ai.model,
    timeoutMs: ai.timeoutMs,
    temperature: ai.temperature,
    maxTokens: ai.maxTokens,
  });
  return new VisionAnalyzer(provider);
}

export function createAnalyzerFromEnv(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): VisionAnalyzer {
  return createAnalyzer(loadConfig({ env }).ai);
}
