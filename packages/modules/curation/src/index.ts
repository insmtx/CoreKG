export type {
  PublishAction,
  PublishRecord,
  PublishTarget,
  ReviewDecision,
} from "./domain/curation.js";

export type {
  CandidateStore,
  CurationRepository,
  GraphDirectory,
  GraphRef,
  NewPublishRecord,
  PublicationWriter,
  PublishOutcome,
  ReviewCandidate,
} from "./application/ports.js";

export { CurationService } from "./application/curation-service.js";
export type { ApproveResult } from "./application/curation-service.js";

export { PostgresCurationRepository } from "./infrastructure/postgres-curation.repository.js";

export { createCurationModule } from "./module.js";
export type { CurationModuleDeps } from "./module.js";
export type {
  CurationAuthenticator,
  CurationAuthorizer,
  CurationCaller,
} from "./interfaces/curation.routes.js";
