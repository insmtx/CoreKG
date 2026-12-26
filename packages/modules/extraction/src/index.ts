export type {
  Candidate,
  CandidatePayload,
  CandidateStatus,
  CandidateTarget,
  EntityPayload,
  EventPayload,
  ExtractionRun,
  ExtractionStatus,
  FactCandidateValue,
  FactPayload,
  RelationPayload,
} from "./domain/extraction.js";

export type {
  ChatGateway,
  ChatMessage,
  ExtractionAccess,
  ExtractionGraph,
  ExtractionRepository,
  GraphDirectory,
  NewCandidate,
  NewRunInput,
  OntologyReader,
  OntologyVocabulary,
  PassageRecord,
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
  hashPayload,
  parseExtractionOutput,
} from "./application/extraction-output.js";
export type { CandidateDraft, ParsedOutput } from "./application/extraction-output.js";

export { PostgresExtractionRepository } from "./infrastructure/postgres-extraction.repository.js";
export { createReviewCandidateStore } from "./infrastructure/review-candidate-store.js";
export type { ReviewCandidate } from "./infrastructure/review-candidate-store.js";

export { createExtractionModule, createExtractionRunner } from "./module.js";
export type { ExtractionModuleDeps, ExtractionRunnerFactoryDeps } from "./module.js";
export type {
  ExtractionAuthenticator,
  ExtractionAuthorizer,
  ExtractionCaller,
} from "./interfaces/extraction.routes.js";
