export { EvidenceService } from "./application/evidence-service.js";
export { PostgresEvidenceRepository } from "./infrastructure/postgres-evidence.repository.js";
export { createEvidenceModule } from "./module.js";
export { createPassageEvidenceLookup, createPassageEvidenceWriter } from "./passage-evidence.js";
export type { PassageEvidenceInput, PassageEvidenceRef } from "./passage-evidence.js";
export { EVIDENCE_TYPES, EVIDENCE_STATUSES, LINK_TARGETS, hasLocator } from "./domain/evidence.js";
export type {
  Evidence,
  EvidenceLink,
  EvidenceStatus,
  EvidenceType,
  LinkTarget,
  VerifyResult,
} from "./domain/evidence.js";
export type { NewEvidence, EvidenceRepository } from "./application/ports.js";
