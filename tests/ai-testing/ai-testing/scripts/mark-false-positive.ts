import fs from 'node:fs';
import { defectsReportPath } from '../src/reporter/defectStore.ts';
import { saveFalsePositive } from '../src/reporter/falsePositives.ts';
import type { Defect } from '../src/types.ts';
import { latestArtifactsDir } from '../src/config.ts';

const [identifier, ...noteParts] = process.argv.slice(2);
if (!identifier) {
  console.error('Usage: npm run false-positive -- <BUG-001|fingerprint> [note]');
  process.exit(1);
}

const dir = latestArtifactsDir();
const reportPath = defectsReportPath(dir);
if (!fs.existsSync(reportPath)) {
  console.error(`No report found at ${reportPath}. Run "npm run report" first.`);
  process.exit(1);
}

const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as { defects?: Defect[] };
const defects = report.defects ?? [];
const target = defects.find((defect) => defect.id === identifier || defect.fingerprint === identifier);
if (!target) {
  console.error(`Defect not found: ${identifier}`);
  process.exit(1);
}

const note = noteParts.join(' ').trim() || undefined;
saveFalsePositive(dir, { fingerprint: target.fingerprint, defectId: target.id }, note);
console.log(`Marked ${target.id} as false positive (${target.fingerprint}).`);
