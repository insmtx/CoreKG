import { describe, expect, it } from "vitest";
import { evaluateGate } from "../src/domain/gate.js";
import type { EvaluationReport } from "../src/domain/report.js";

function report(
  recallAt10: number | null,
  permissionLeakageCount = 0,
): EvaluationReport {
  return {
    schemaVersion: 1,
    generatedAt: "2026-12-18T00:00:00.000Z",
    dataset: { version: "v1", hash: "hash", itemCount: 1, evaluatedCount: 1 },
    config: { topK: 10, limit: null },
    metrics: {
      queryCount: 1,
      answerableQueryCount: recallAt10 === null ? 0 : 1,
      noGoldQueryCount: recallAt10 === null ? 1 : 0,
      recallAt10,
      ndcgAt10: recallAt10,
      evidenceCitationAccuracy: null,
      evidenceQueryCount: 0,
      permissionLeakageCount,
      permissionLeakageQueryCount: permissionLeakageCount > 0 ? 1 : 0,
      permissionLeakageRate: permissionLeakageCount > 0 ? 1 : 0,
    },
    details: [],
    durationMs: 1,
  };
}

describe("evaluateGate", () => {
  it("passes when Recall@10 drops exactly 2 percentage points or less", () => {
    const gate = evaluateGate(report(0.88), report(0.9));
    expect(gate.passed).toBe(true);
    expect(gate.failures).toEqual([]);
    expect(gate.checks.recallAt10.drop).toBeCloseTo(0.02, 10);
  });

  it("blocks when Recall@10 drops more than 2 percentage points by default", () => {
    const gate = evaluateGate(report(0.879), report(0.9));
    expect(gate.passed).toBe(false);
    expect(gate.failures[0]?.code).toBe("recall_at_10_drop");
    expect(gate.checks.recallAt10.passed).toBe(false);
  });

  it("blocks any permission leakage by default", () => {
    const gate = evaluateGate(report(0.95, 1), report(0.95, 0));
    expect(gate.passed).toBe(false);
    expect(gate.failures.map((failure) => failure.code)).toEqual(["permission_leakage"]);
    expect(gate.checks.permissionLeakage.passed).toBe(false);
  });

  it("honors custom thresholds", () => {
    const gate = evaluateGate(report(0.8, 2), report(0.95, 0), {
      maxRecallAt10Drop: 0.2,
      maxPermissionLeakage: 2,
    });
    expect(gate.passed).toBe(true);
    expect(gate.thresholds).toEqual({
      maxRecallAt10Drop: 0.2,
      maxPermissionLeakage: 2,
    });
  });

  it("blocks when baseline has Recall@10 but current report does not", () => {
    const gate = evaluateGate(report(null), report(0.9));
    expect(gate.passed).toBe(false);
    expect(gate.failures[0]?.code).toBe("missing_current_recall_at_10");
  });
});
