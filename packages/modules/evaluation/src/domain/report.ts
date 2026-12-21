import type { AggregateMetrics, QueryMetrics } from "./metrics.js";

export interface EvaluationReportDetail {
  index: number;
  query: string;
  namespaceIds: string[];
  goldIds: string[];
  expectedEvidence: string[];
  forbiddenIds: string[];
  retrieved: Array<{
    rank: number;
    passagePublicId: string;
    documentPublicId: string;
    documentVersionPublicId: string;
    score: number;
    evidenceIds: string[];
  }>;
  metrics: QueryMetrics;
  durationMs: number;
  retrievalTookMs: number;
}

export interface EvaluationReport {
  schemaVersion: 1;
  generatedAt: string;
  dataset: {
    version: string;
    hash: string;
    itemCount: number;
    evaluatedCount: number;
  };
  config: {
    topK: number;
    limit: number | null;
  };
  metrics: AggregateMetrics;
  details: EvaluationReportDetail[];
  durationMs: number;
}
