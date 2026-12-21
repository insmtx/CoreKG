import fs from 'node:fs';
import path from 'node:path';
import type { Defect, DefectEvidence } from '../types.ts';
import { artifactsDir } from '../config.ts';
import { loadFalsePositives, reportsDir } from './falsePositives.ts';

interface MergedDefect extends Defect {
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
}

export function rawDefectsPath(dir = artifactsDir()): string {
  return path.join(reportsDir(dir), 'raw-defects.jsonl');
}

export function defectsReportPath(dir = artifactsDir()): string {
  return path.join(reportsDir(dir), 'defects.json');
}

export function resetRawDefects(dir = artifactsDir()): void {
  fs.mkdirSync(reportsDir(dir), { recursive: true });
  fs.writeFileSync(rawDefectsPath(dir), '', 'utf8');
}

export function appendDefects(defects: Defect[], dir = artifactsDir()): void {
  if (defects.length === 0) return;
  fs.mkdirSync(reportsDir(dir), { recursive: true });
  const lines = defects.map((defect) =>
    JSON.stringify({
      ...defect,
      id: defect.id ?? '',
      evidence: defect.evidence ?? {},
      falsePositive: false,
      recordedAt: defect.recordedAt ?? new Date().toISOString(),
    }),
  );
  fs.appendFileSync(rawDefectsPath(dir), `${lines.join('\n')}\n`, 'utf8');
}

function mergeEvidence(a: DefectEvidence, b: DefectEvidence | undefined): DefectEvidence {
  const merged: DefectEvidence = { ...a };
  if (b) {
    for (const key of ['screenshot', 'trace', 'logs', 'har'] as const) {
      if (b[key]) merged[key] = b[key];
    }
  }
  return merged;
}

function finalizeEvidence(defect: Defect, dir: string): DefectEvidence {
  const evidence = mergeEvidence({}, defect.evidence);
  if (defect.testSlug && !evidence.logs) {
    const logsRel = `logs/${defect.testSlug}.json`;
    if (fs.existsSync(path.join(dir, logsRel))) evidence.logs = logsRel;
  }
  for (const key of ['screenshot', 'trace', 'logs', 'har'] as const) {
    const value = evidence[key];
    if (!value) {
      delete evidence[key];
      continue;
    }
    const abs = path.isAbsolute(value) ? value : path.join(dir, value);
    if (!fs.existsSync(abs)) delete evidence[key];
  }
  return evidence;
}

export function aggregateDefects(dir = artifactsDir()): Defect[] {
  const file = rawDefectsPath(dir);
  const merged = new Map<string, MergedDefect>();

  if (fs.existsSync(file)) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!parsed || typeof parsed.fingerprint !== 'string' || !parsed.fingerprint) continue;
      const record = parsed as unknown as Defect;
      const recordedAt = typeof record.recordedAt === 'string' ? record.recordedAt : new Date(0).toISOString();
      const existing = merged.get(record.fingerprint);

      if (!existing) {
        merged.set(record.fingerprint, {
          ...record,
          id: '',
          falsePositive: false,
          evidence: mergeEvidence({}, record.evidence),
          firstSeenAt: recordedAt,
          lastSeenAt: recordedAt,
          occurrences: 1,
        });
        continue;
      }

      if (record.title) existing.title = record.title;
      if (record.category) existing.category = record.category;
      if (record.severity) existing.severity = record.severity;
      if (typeof record.confidence === 'number') existing.confidence = record.confidence;
      if (record.source) existing.source = record.source;
      if (record.module) existing.module = record.module;
      if (record.page) existing.page = record.page;
      if (record.step) existing.step = record.step;
      if (record.steps && record.steps.length > 0) existing.steps = record.steps;
      if (record.description) existing.description = record.description;
      if (record.suggestion) existing.suggestion = record.suggestion;
      if (!existing.testSlug && record.testSlug) existing.testSlug = record.testSlug;
      existing.evidence = mergeEvidence(existing.evidence, record.evidence);
      if (recordedAt < existing.firstSeenAt) existing.firstSeenAt = recordedAt;
      if (recordedAt > existing.lastSeenAt) existing.lastSeenAt = recordedAt;
      existing.occurrences += 1;
    }
  }

  const marks = loadFalsePositives(dir);
  const ordered = [...merged.values()].sort(
    (a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt) || a.fingerprint.localeCompare(b.fingerprint),
  );

  return ordered.map((record, index) => {
    const defect: Defect = {
      id: `BUG-${String(index + 1).padStart(3, '0')}`,
      fingerprint: record.fingerprint,
      title: record.title,
      category: record.category,
      severity: record.severity,
      confidence: record.confidence,
      source: record.source,
      module: record.module ?? '',
      page: record.page,
      step: record.step,
      steps: record.steps ?? [],
      description: record.description,
      evidence: finalizeEvidence(record, dir),
      falsePositive: Boolean(marks[record.fingerprint]),
    };
    if (record.suggestion) defect.suggestion = record.suggestion;
    return defect;
  });
}

export function writeDefectsReport(dir = artifactsDir()): Defect[] {
  const defects = aggregateDefects(dir);
  fs.mkdirSync(reportsDir(dir), { recursive: true });
  fs.writeFileSync(
    defectsReportPath(dir),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), defects }, null, 2)}\n`,
    'utf8',
  );
  return defects;
}
