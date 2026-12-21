import fs from 'node:fs';
import path from 'node:path';
import type { Defect } from '../types.ts';
import { artifactsDir } from '../config.ts';

export interface FalsePositiveMark {
  fingerprint: string;
  defectId?: string;
  note?: string;
  markedAt: string;
}

export type FalsePositiveMap = Record<string, FalsePositiveMark>;

export function reportsDir(dir = artifactsDir()): string {
  return path.join(dir, 'reports');
}

export function falsePositivesPath(dir = artifactsDir()): string {
  return path.join(reportsDir(dir), 'false-positives.json');
}

export function loadFalsePositives(dir = artifactsDir()): FalsePositiveMap {
  try {
    const parsed = JSON.parse(fs.readFileSync(falsePositivesPath(dir), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as FalsePositiveMap;
  } catch {
    return {};
  }
}

export function saveFalsePositive(
  dir: string,
  defect: { fingerprint: string; defectId?: string },
  note?: string,
): FalsePositiveMark {
  const map = loadFalsePositives(dir);
  const mark: FalsePositiveMark = {
    fingerprint: defect.fingerprint,
    markedAt: new Date().toISOString(),
  };
  if (defect.defectId) mark.defectId = defect.defectId;
  if (note) mark.note = note;
  map[defect.fingerprint] = mark;

  fs.mkdirSync(reportsDir(dir), { recursive: true });
  fs.writeFileSync(falsePositivesPath(dir), `${JSON.stringify(map, null, 2)}\n`, 'utf8');

  const reportPath = path.join(reportsDir(dir), 'defects.json');
  if (fs.existsSync(reportPath)) {
    try {
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as { defects?: Defect[] };
      if (Array.isArray(report.defects)) {
        for (const item of report.defects) {
          if (item.fingerprint === defect.fingerprint) item.falsePositive = true;
        }
        fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      }
    } catch {
      // defects.json is best-effort here; aggregate will re-apply marks next run
    }
  }

  return mark;
}

export function applyFalsePositives(defects: Defect[], dir = artifactsDir()): Defect[] {
  const marks = loadFalsePositives(dir);
  return defects.map((defect) => (marks[defect.fingerprint] ? { ...defect, falsePositive: true } : defect));
}
