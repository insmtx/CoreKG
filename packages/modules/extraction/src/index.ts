export type {
  BlockOutputSnapshot,
  Candidate,
  CandidateEvidence,
  CandidateLinkKind,
  CandidatePayload,
  CandidatePublication,
  CandidateStatus,
  CandidateTarget,
  CandidateView,
  EntityPayload,
  EventPayload,
  ExtractionBlock,
  ExtractionBlockStatus,
  ExtractionRun,
  ExtractionStatus,
  FactCandidateValue,
  FactPayload,
  OutputSnapshotRef,
  RelationPayload,
  SourceCandidateView,
} from "./domain/extraction.js";

export type {
  BlockClaimInput,
  BlockSettleInput,
  CandidateEditInput,
  CandidateListFilter,
  CandidateRunListFilter,
  CandidateValidationOutcome,
  CandidateValidator,
  ChatGateway,
  ChatMessage,
  ExtractionAccess,
  ExtractionGraph,
  ExtractionModelProfile,
  ExtractionModelProvider,
  ExtractionRepository,
  GraphDirectory,
  ModelProfileDirectory,
  NewBlockInput,
  NewCandidate,
  NewRunInput,
  OntologyReader,
  OntologyVocabulary,
  PassageRecord,
  PrepareRetryResult,
  PublicationRecordInput,
  RunPatch,
  VersionTarget,
  VocabularyClass,
  VocabularyProperty,
  VocabularyRelation,
} from "./application/ports.js";

export {
  createExtractionEnqueuer,
  EXTRACT_JOB_TYPE,
  EXTRACT_QUEUE,
  PIPELINE_VERSION,
  PROMPT_VERSION,
} from "./application/extraction-enqueuer.js";
export type { ExtractionEnqueuer } from "./application/extraction-enqueuer.js";
export { ExtractionService } from "./application/extraction-service.js";
export type {
  ExtractionServiceOptions,
  ExtractionTriggerInput,
} from "./application/extraction-service.js";
export { CandidateService } from "./application/candidate-service.js";
export {
  buildRunSnapshot,
  DEFAULT_MAX_INPUT_CHARS,
  EXTRACTION_MAX_BATCH_TOKENS,
  EXTRACTION_MAX_TOKENS,
  EXTRACTION_TEMPERATURE,
  MAX_INPUT_CHARS_LIMIT,
  planExtractionRun,
} from "./application/extraction-run-service.js";
export type {
  ExtractionRunSnapshot,
  PlannedBlock,
  PlannedRun,
} from "./application/extraction-run-service.js";
export { registerExtractionConsumers } from "./application/consumers.js";
export type { PassageCreatedTrigger } from "./application/consumers.js";
export {
  batchPassages,
  ExtractionRunner,
} from "./application/extraction-runner.js";
export type {
  ExtractionRunnerDeps,
  PassageEvidenceInput,
  PassageEvidenceWriter,
} from "./application/extraction-runner.js";
export {
  buildExtractionMessages,
  canonicalHash,
  EXTRACTION_PROMPT_TEMPLATE_V1,
  hashPayload,
  parseExtractionOutput,
  sanitizeFailureText,
  sha256Hex,
} from "./application/extraction-output.js";
export type { CandidateDraft, ParsedOutput } from "./application/extraction-output.js";

export { PostgresExtractionRepository } from "./infrastructure/postgres-extraction.repository.js";
export { createModelProfileDirectory } from "./infrastructure/model-profile-directory.js";
export type { ModelProfileSource } from "./infrastructure/model-profile-directory.js";
export { createReviewCandidateStore } from "./infrastructure/review-candidate-store.js";
export type {
  ReviewCandidate,
  ReviewEvidence,
  ReviewPublication,
} from "./infrastructure/review-candidate-store.js";
export { createSourceCandidateReader } from "./infrastructure/source-candidate-reader.js";

export { createExtractionModule, createExtractionRunner } from "./module.js";
export type { ExtractionModuleDeps, ExtractionRunnerFactoryDeps } from "./module.js";
export type {
  ExtractionAuthenticator,
  ExtractionAuthorizer,
  ExtractionCaller,
} from "./interfaces/extraction.routes.js";
