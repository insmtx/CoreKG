import type { EvaluationReport } from "./report.js";

export interface GateThresholds {
  /** Maximum allowed Recall@10 drop as a fraction (2 percentage points = 0.02). */
  maxRecallAt10Drop: number;
  maxPermissionLeakage: number;
}

export const DEFAULT_GATE_THRESHOLDS: GateThresholds = {
  maxRecallAt10Drop: 0.02,
  maxPermissionLeakage: 0,
};

export interface GateFailure {
  code: "recall_at_10_drop" | "missing_current_recall_at_10" | "permission_leakage";
  baseline: number | null;
  current: number | null;
  threshold: number;
  message: string;
}

export interface GateResult {
  passed: boolean;
  thresholds: GateThresholds;
  checks: {
    recallAt10: {
      baseline: number | null;
      current: number | null;
      drop: number | null;
      threshold: number;
      passed: boolean;
    };
    permissionLeakage: {
      baseline: number;
      current: number;
      threshold: number;
      passed: boolean;
    };
  };
  failures: GateFailure[];
}

const EPSILON = 1e-9;

export function evaluateGate(
  current: EvaluationReport,
  baseline: EvaluationReport,
  overrides: Partial<GateThresholds> = {},
): GateResult {
  const thresholds: GateThresholds = {
    maxRecallAt10Drop:
      overrides.maxRecallAt10Drop ?? DEFAULT_GATE_THRESHOLDS.maxRecallAt10Drop,
    maxPermissionLeakage:
      overrides.maxPermissionLeakage ?? DEFAULT_GATE_THRESHOLDS.maxPermissionLeakage,
  };
  const failures: GateFailure[] = [];
  const baselineRecall = baseline.metrics.recallAt10;
  const currentRecall = current.metrics.recallAt10;
  const drop =
    baselineRecall !== null && currentRecall !== null
      ? baselineRecall - currentRecall
      : null;
  let recallPassed = true;
  if (baselineRecall !== null && currentRecall === null) {
    recallPassed = false;
    failures.push({
      code: "missing_current_recall_at_10",
      baseline: baselineRecall,
      current: null,
      threshold: thresholds.maxRecallAt10Drop,
      message: "current report has no Recall@10 while baseline does",
    });
  } else if (drop !== null && drop > thresholds.maxRecallAt10Drop + EPSILON) {
    recallPassed = false;
    failures.push({
      code: "recall_at_10_drop",
      baseline: baselineRecall,
      current: currentRecall,
      threshold: thresholds.maxRecallAt10Drop,
      message: `Recall@10 dropped by ${formatPoints(drop)}pt (limit ${formatPoints(thresholds.maxRecallAt10Drop)}pt)`,
    });
  }

  const baselineLeakage = baseline.metrics.permissionLeakageCount;
  const currentLeakage = current.metrics.permissionLeakageCount;
  const leakagePassed =
    currentLeakage <= thresholds.maxPermissionLeakage + EPSILON;
  if (!leakagePassed) {
    failures.push({
      code: "permission_leakage",
      baseline: baselineLeakage,
      current: currentLeakage,
      threshold: thresholds.maxPermissionLeakage,
      message: `permission leakage count ${currentLeakage} exceeds ${thresholds.maxPermissionLeakage}`,
    });
  }

  return {
    passed: failures.length === 0,
    thresholds,
    checks: {
      recallAt10: {
        baseline: baselineRecall,
        current: currentRecall,
        drop,
        threshold: thresholds.maxRecallAt10Drop,
        passed: recallPassed,
      },
      permissionLeakage: {
        baseline: baselineLeakage,
        current: currentLeakage,
        threshold: thresholds.maxPermissionLeakage,
        passed: leakagePassed,
      },
    },
    failures,
  };
}

function formatPoints(value: number): string {
  return `${(value * 100).toFixed(2)}`;
}
