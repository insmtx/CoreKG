import { resetRawDefects, writeDefectsReport } from './defectStore.ts';
import { artifactsDir } from '../config.ts';

export default class InspectorReporter {
  onBegin(): void {
    resetRawDefects(artifactsDir());
  }

  onEnd(): void {
    const dir = artifactsDir();
    try {
      const defects = writeDefectsReport(dir);
      const active = defects.filter((defect) => !defect.falsePositive).length;
      console.log(`[ai-inspector] ${defects.length} defect(s) (${active} active) -> ${dir}/reports/defects.json`);
    } catch (error) {
      console.error('[ai-inspector] failed to write defect report:', error instanceof Error ? error.message : String(error));
    }
  }
}
