import type { Defect, DefectCategory, DefectEvidence, Severity } from '../types.ts';
import { moduleFromUrl } from '../utils/module.ts';
import { shorthandFingerprint } from '../utils/paths.ts';

const CATEGORIES: DefectCategory[] = ['UI', 'Interaction', 'Logic', 'Runtime', 'Performance'];
const SEVERITIES: Severity[] = ['P0', 'P1', 'P2', 'P3'];

export interface NormalizeContext {
  page: string;
  module?: string;
  step?: string;
  steps?: string[];
  evidence?: DefectEvidence;
}

function toArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.defects)) return record.defects;
    if ('title' in record) return [record];
  }
  return [];
}

function tryParse(text: string): unknown[] {
  try {
    return toArray(JSON.parse(text));
  } catch {
    return [];
  }
}

export function parseModelResponse(text: string): unknown[] {
  if (typeof text !== 'string' || !text.trim()) return [];
  const trimmed = text.trim();
  const candidates: string[] = [];

  const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fence.exec(trimmed)) !== null) {
    if (match[1]) candidates.push(match[1].trim());
  }
  candidates.push(trimmed);

  for (const candidate of candidates) {
    const direct = tryParse(candidate);
    if (direct.length > 0) return direct;

    const arrayStart = candidate.indexOf('[');
    const arrayEnd = candidate.lastIndexOf(']');
    if (arrayStart !== -1 && arrayEnd > arrayStart) {
      const parsed = tryParse(candidate.slice(arrayStart, arrayEnd + 1));
      if (parsed.length > 0) return parsed;
    }

    const objectStart = candidate.indexOf('{');
    const objectEnd = candidate.lastIndexOf('}');
    if (objectStart !== -1 && objectEnd > objectStart) {
      const parsed = tryParse(candidate.slice(objectStart, objectEnd + 1));
      if (parsed.length > 0) return parsed;
    }
  }

  return [];
}

function normalizeCategory(value: unknown): DefectCategory {
  if (typeof value === 'string') {
    const match = CATEGORIES.find((c) => c.toLowerCase() === value.trim().toLowerCase());
    if (match) return match;
  }
  return 'UI';
}

function normalizeSeverity(value: unknown): Severity {
  if (typeof value === 'string') {
    const upper = value.trim().toUpperCase();
    if ((SEVERITIES as string[]).includes(upper)) return upper as Severity;
  }
  return 'P3';
}

function normalizeConfidence(value: unknown): number {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  if (!Number.isFinite(numeric)) return 0.5;
  return Math.min(1, Math.max(0, numeric));
}

function textField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function stepsField(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => textField(item)).filter(Boolean);
}

export function normalizeModelDefects(items: unknown[], context: NormalizeContext): Defect[] {
  const defects: Defect[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const title = textField(record.title);
    if (!title) continue;

    const category = normalizeCategory(record.category);
    const severity = normalizeSeverity(record.severity);
    const step = textField(record.step) || (context.step ?? '');
    const moduleName = textField(record.module) || context.module || moduleFromUrl(context.page);
    const steps = stepsField(record.steps);
    if (steps.length === 0 && context.steps && context.steps.length > 0) steps.push(...context.steps);
    if (steps.length === 0 && step) steps.push(step);
    const description = textField(record.description) || title;
    const suggestion = textField(record.suggestion);
    const fingerprint = shorthandFingerprint('ai', [category, title.toLowerCase(), context.page]);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);

    const defect: Defect = {
      id: '',
      fingerprint,
      title,
      category,
      severity,
      confidence: normalizeConfidence(record.confidence),
      source: 'ai',
      module: moduleName,
      page: context.page,
      step,
      steps,
      description,
      evidence: context.evidence ? { ...context.evidence } : {},
      falsePositive: false,
    };
    if (suggestion) defect.suggestion = suggestion;
    defects.push(defect);
  }

  return defects;
}
