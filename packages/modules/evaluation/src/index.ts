export {
  DatasetValidationError,
  evaluationDatasetLineSchema,
  hashDatasetItems,
  parseEvaluationDataset,
} from "./domain/dataset.js";
export type {
  EvaluationDatasetItem,
  ParsedEvaluationDataset,
} from "./domain/dataset.js";
export {
  METRIC_TOP_K,
  computeAggregateMetrics,
  evaluateQueryMetrics,
} from "./domain/metrics.js";
export type {
  AggregateMetrics,
  QueryMetrics,
  RetrievalMetricItem,
} from "./domain/metrics.js";
export {
  DEFAULT_GATE_THRESHOLDS,
  evaluateGate,
} from "./domain/gate.js";
export type {
  GateFailure,
  GateResult,
  GateThresholds,
} from "./domain/gate.js";
export type {
  EvaluationReport,
  EvaluationReportDetail,
} from "./domain/report.js";
export { toRetrievalQueryRequest } from "./application/ports.js";
export type {
  EvaluationRetrievalPort,
  EvaluationRetrievalRequest,
  RetrievalMode,
  RetrievalQueryRequest,
  RetrievalQueryResponse,
} from "./application/ports.js";
export { runEvaluation } from "./application/evaluation-runner.js";
export type { RunEvaluationOptions } from "./application/evaluation-runner.js";
export { HttpRetrievalClient } from "./infrastructure/http-retrieval-client.js";
export type { HttpRetrievalClientOptions } from "./infrastructure/http-retrieval-client.js";
export { main as mainCli } from "./runner/cli.js";
export type { CliDeps } from "./runner/cli.js";
