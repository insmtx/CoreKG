import type { RetrievalItemResponse } from "@corekg/contracts";

type PassageItem = Extract<RetrievalItemResponse, { kind: "passage" }>;
import { describe, expect, it } from "vitest";
import { evaluationDatasetLineSchema, type EvaluationDatasetItem } from "../src/domain/dataset.js";
import {
  computeAggregateMetrics,
  evaluateQueryMetrics,
} from "../src/domain/metrics.js";

function item(overrides: Partial<EvaluationDatasetItem> = {}): EvaluationDatasetItem {
  return evaluationDatasetLineSchema.parse({
    query: "q",
    namespace_ids: ["Ns"],
    filters: {},
    gold_ids: ["Pp1"],
    expected_evidence: ["Ev1"],
    ...overrides,
  });
}

function result(
  passage: string,
  overrides: {
    document?: string;
    evidence?: Array<{ public_id: string; type: string; page: number | null; block_id: string }>;
    score?: number;
  } = {},
): PassageItem {
  return {
    kind: "passage",
    passage_public_id: passage,
    document_public_id: overrides.document ?? `Dx-${passage}`,
    document_version_public_id: `Vx-${passage}`,
    namespace_id: "Ns",
    content: "content",
    content_type: "text",
    heading_path: [],
    page_start: 1,
    page_end: 1,
    scores: { recall: overrides.score ?? 1, rerank: null, final: overrides.score ?? 1 },
    evidence: overrides.evidence ?? [
      { public_id: `Ev-${passage}`, type: "document_passage", page: 1, block_id: `b-${passage}` },
    ],
  };
}

describe("evaluateQueryMetrics", () => {
  it("computes Recall@10 and NDCG@10 over the top 10 only", () => {
    const results = Array.from({ length: 11 }, (_, index) =>
      result(index === 0 ? "Pp1" : index === 10 ? "Pp2" : `Px${index}`),
    );
    const metrics = evaluateQueryMetrics(item({ gold_ids: ["Pp1", "Pp2"], expected_evidence: [] }), results);
    expect(metrics.recallAt10).toBe(0.5);
    const ideal = 1 + 1 / Math.log2(3);
    expect(metrics.ndcgAt10).toBeCloseTo(1 / ideal, 10);
    expect(metrics.evidenceCitationAccuracy).toBeNull();
  });

  it("discounts lower ranks in NDCG and deduplicates repeated gold matches", () => {
    const ranked = [result("Px"), result("Pp1"), result("Pp1")];
    const metrics = evaluateQueryMetrics(
      item({ gold_ids: ["Pp1", "Dx-Pp2"], expected_evidence: [] }),
      ranked,
    );
    const ideal = 1 + 1 / Math.log2(3);
    expect(metrics.recallAt10).toBe(0.5);
    expect(metrics.ndcgAt10).toBeCloseTo((1 / Math.log2(3)) / ideal, 10);
  });

  it("keeps response order for tied scores", () => {
    const goldFirst = evaluateQueryMetrics(
      item({ gold_ids: ["Pp1"], expected_evidence: [] }),
      [result("Pp1", { score: 0.5 }), result("Px", { score: 0.5 })],
    );
    const goldSecond = evaluateQueryMetrics(
      item({ gold_ids: ["Pp1"], expected_evidence: [] }),
      [result("Px", { score: 0.5 }), result("Pp1", { score: 0.5 })],
    );
    expect(goldFirst.ndcgAt10).toBe(1);
    expect(goldSecond.ndcgAt10).toBeCloseTo(1 / Math.log2(3), 10);
  });

  it("handles no-gold queries without NaN", () => {
    const metrics = evaluateQueryMetrics(item({ gold_ids: [], expected_evidence: [] }), [result("Px")]);
    expect(metrics.recallAt10).toBeNull();
    expect(metrics.ndcgAt10).toBeNull();
    expect(metrics.evidenceCitationAccuracy).toBeNull();
    expect(metrics.permissionLeakageCount).toBe(0);
  });

  it("matches expected evidence by public id or block id", () => {
    const metrics = evaluateQueryMetrics(
      item({ gold_ids: [], expected_evidence: ["Ev1", "b-1", "Ev-missing"] }),
      [result("Pp1", { evidence: [{ public_id: "Ev1", type: "document_passage", page: 1, block_id: "b-1" }] })],
    );
    expect(metrics.evidenceCitationAccuracy).toBeCloseTo(2 / 3, 10);
  });

  it("deduplicates forbidden ids and detects optional ACL leak markers", () => {
    const leaked = result("PpSecret", {
      evidence: [{ public_id: "EvForbidden", type: "document_passage", page: 1, block_id: "b-x" }],
    });
    const metrics = evaluateQueryMetrics(
      item({
        gold_ids: [],
        expected_evidence: [],
        forbidden_ids: ["PpSecret", "EvForbidden"],
      }),
      [leaked, leaked],
    );
    expect(metrics.permissionLeakageIds).toEqual(["EvForbidden", "PpSecret"]);
    expect(metrics.permissionLeakageCount).toBe(2);

    const marked = result("PpMarked") as PassageItem & { acl?: { authorized: boolean } };
    marked.acl = { authorized: false };
    const markerMetrics = evaluateQueryMetrics(
      item({ gold_ids: [], expected_evidence: [] }),
      [marked],
    );
    expect(markerMetrics.permissionLeakageIds).toEqual(["PpMarked"]);
  });
});

describe("computeAggregateMetrics", () => {
  it("averages answerable queries and excludes no-gold queries from recall/NDCG", () => {
    const answerable = evaluateQueryMetrics(
      item({ gold_ids: ["Pp1", "Pp2"], expected_evidence: ["Ev1"] }),
      [result("Pp1", { evidence: [{ public_id: "Ev1", type: "document_passage", page: 1, block_id: "b1" }] })],
    );
    const noGold = evaluateQueryMetrics(
      item({ gold_ids: [], expected_evidence: [] }),
      [result("Px")],
    );
    const aggregate = computeAggregateMetrics([answerable, noGold]);
    expect(aggregate.queryCount).toBe(2);
    expect(aggregate.answerableQueryCount).toBe(1);
    expect(aggregate.noGoldQueryCount).toBe(1);
    expect(aggregate.recallAt10).toBe(0.5);
    expect(aggregate.evidenceCitationAccuracy).toBe(1);
    expect(aggregate.permissionLeakageRate).toBe(0);
    expect(Number.isNaN(aggregate.ndcgAt10)).toBe(false);
  });

  it("returns null aggregates rather than NaN when no query has gold or evidence", () => {
    const noGold = evaluateQueryMetrics(
      item({ gold_ids: [], expected_evidence: [] }),
      [],
    );
    const aggregate = computeAggregateMetrics([noGold]);
    expect(aggregate.recallAt10).toBeNull();
    expect(aggregate.ndcgAt10).toBeNull();
    expect(aggregate.evidenceCitationAccuracy).toBeNull();
    expect(aggregate.permissionLeakageRate).toBe(0);
  });
});
