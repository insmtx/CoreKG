import { performance } from "node:perf_hooks";
import type { EvaluationDatasetItem } from "../domain/dataset.js";
import {
  computeAggregateMetrics,
  evaluateQueryMetrics,
  METRIC_TOP_K,
} from "../domain/metrics.js";
import type { EvaluationReport, EvaluationReportDetail } from "../domain/report.js";
import type { EvaluationRetrievalPort, RetrievalMode } from "./ports.js";

export interface RunEvaluationOptions {
  port: EvaluationRetrievalPort;
  items: EvaluationDatasetItem[];
  datasetHash: string;
  datasetVersion?: string;
  topK?: number;
  limit?: number;
  /** Overrides the per-item dataset mode for the whole run. */
  mode?: RetrievalMode;
  now?: () => Date;
  monotonic?: () => number;
}

export async function runEvaluation(
  options: RunEvaluationOptions,
): Promise<EvaluationReport> {
  const topK = options.topK ?? METRIC_TOP_K;
  if (!Number.isInteger(topK) || topK <= 0) {
    throw new Error("topK must be a positive integer");
  }
  if (
    options.limit !== undefined &&
    (!Number.isInteger(options.limit) || options.limit <= 0)
  ) {
    throw new Error("limit must be a positive integer");
  }
  if (options.items.length === 0) {
    throw new Error("dataset has no items");
  }
  const selected =
    options.limit === undefined
      ? options.items
      : options.items.slice(0, options.limit);
  const now = options.now ?? (() => new Date());
  const monotonic = options.monotonic ?? (() => performance.now());
  const startedAt = monotonic();
  const details: EvaluationReportDetail[] = [];

  for (let index = 0; index < selected.length; index += 1) {
    const item = selected[index];
    if (item === undefined) {
      continue;
    }
    const itemStartedAt = monotonic();
    const mode = options.mode ?? item.mode;
    const response = await options.port.query({
      query: item.query,
      namespaceIds: item.namespace_ids,
      filters: item.filters,
      topK,
      ...(mode === undefined ? {} : { mode }),
    });
    const durationMs = monotonic() - itemStartedAt;
    const passages = response.items.filter(
      (result): result is Extract<typeof result, { kind: "passage" }> =>
        result.kind === "passage",
    );
    details.push({
      index,
      query: item.query,
      namespaceIds: item.namespace_ids,
      goldIds: item.gold_ids,
      expectedEvidence: item.expected_evidence,
      forbiddenIds: item.forbidden_ids ?? [],
      retrieved: passages.slice(0, topK).map((result, rankIndex) => ({
        rank: rankIndex + 1,
        passagePublicId: result.passage_public_id,
        documentPublicId: result.document_public_id,
        documentVersionPublicId: result.document_version_public_id,
        score: result.scores.final,
        evidenceIds: result.evidence.flatMap((evidence) =>
          [evidence.public_id, evidence.block_id].filter((id) => id !== ""),
        ),
      })),
      metrics: evaluateQueryMetrics(item, passages, topK),
      durationMs,
      retrievalTookMs: response.took_ms,
    });
  }

  const durationMs = monotonic() - startedAt;
  return {
    schemaVersion: 1,
    generatedAt: now().toISOString(),
    dataset: {
      version: options.datasetVersion ?? "unversioned",
      hash: options.datasetHash,
      itemCount: options.items.length,
      evaluatedCount: selected.length,
    },
    config: { topK, limit: options.limit ?? null },
    metrics: computeAggregateMetrics(details.map((detail) => detail.metrics)),
    details,
    durationMs,
  };
}
