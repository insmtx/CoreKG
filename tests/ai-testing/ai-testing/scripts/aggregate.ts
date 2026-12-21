import { writeDefectsReport } from '../src/reporter/defectStore.ts';
import { latestArtifactsDir } from '../src/config.ts';

const dir = latestArtifactsDir();
const defects = writeDefectsReport(dir);
const active = defects.filter((defect) => !defect.falsePositive).length;
console.log(`[ai-inspector] ${defects.length} defect(s) (${active} active) -> ${dir}/reports/defects.json`);
