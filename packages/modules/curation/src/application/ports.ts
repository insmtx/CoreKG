import type { Id } from "@corekg/shared";
import type { GraphObjectSnapshot } from "@corekg/contracts";
import type {
  PublishAction,
  PublishRecordActorType,
  PublishTarget,
  ReviewDecision,
} from "../domain/curation.js";

export type { GraphObjectSnapshot };

/**
 * Publish-record read model returned by the repository and serialized to the
 * wire DTO. Lives in application (not domain) because it carries the
 * API-contract snapshot type; the domain keeps the pure action/actor unions.
 */
export interface PublishRecord {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  targetType: PublishTarget;
  targetId: Id;
  targetPublicId: string;
  version: number;
  action: PublishAction;
  publishedBy: Id | null;
  /** Public id of the acting user; null for system records and legacy rows. */
  changedByPublicId: string | null;
  evidenceIds: Id[];
  reason: string;
  createdAt: Date;
  snapshotBefore: GraphObjectSnapshot | null;
  snapshotAfter: GraphObjectSnapshot | null;
  effectiveOntologyVersionId: Id | null;
  effectiveOntologyPublicId: string | null;
  actorType: PublishRecordActorType;
  /** Stage 2 automatic publication stays off in stage 1. */
  auto: boolean;
  policyHash: string | null;
  restoredFrom: Id | null;
  restoredFromPublicId: string | null;
}

export interface ReviewEvidence {
  publicId: string;
  content: string;
  page: number | null;
  documentId: string | null;
}

/** Wire-safe validation error; structurally matches contracts candidateValidationErrorSchema. */
export interface CandidateValidationErrorView {
  code: string;
  field?: string | undefined;
  message?: string | undefined;
  rule_id?: number | undefined;
  rule_kind?: string | undefined;
  object_type?: string | undefined;
}

/** Forward mapping candidate -> formal graph object (append-only). */
export interface ReviewPublication {
  targetType: string;
  targetPublicId: string;
  linkKind: string;
  publishRecordPublicId: string | null;
  createdAt: Date;
}

export interface ReviewCandidate {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  runPublicId: string;
  targetType: string;
  payload: unknown;
  confidence: number | null;
  evidenceIds: Id[];
  evidence: ReviewEvidence[];
  status: string;
  version: number;
  validationErrors: CandidateValidationErrorView[];
  editedByPublicId: string | null;
  editedAt: Date | null;
  effectiveOntologyPublicId: string | null;
  publications: ReviewPublication[];
  /** extraction_runs.created_by; null for legacy rows and system runs. */
  createdBy: Id | null;
}

export interface ReviewFilters {
  status: string | undefined;
  targetType: string | undefined;
  hasValidationErrors: boolean | undefined;
  minConfidence: number | undefined;
  maxConfidence: number | undefined;
  cursor: Id | undefined;
  limit: number;
}

/** Implemented by extraction; curation never imports its tables. */
export interface CandidateStore {
  list(input: {
    orgId: Id;
    namespaceId: Id;
    status: string | undefined;
    targetType: string | undefined;
    hasValidationErrors: boolean | undefined;
    minConfidence: number | undefined;
    maxConfidence: number | undefined;
    cursor: Id | undefined;
    limit: number;
  }): Promise<{ items: ReviewCandidate[]; nextCursor: string | null }>;
  find(orgId: Id, publicId: string): Promise<ReviewCandidate | undefined>;
  setStatus(id: Id, status: string): Promise<void>;
  setValidationErrors(id: Id, errors: CandidateValidationErrorView[]): Promise<void>;
  /** Append-only forward mapping; duplicates are ignored by the store. */
  recordPublications(input: {
    candidateId: Id;
    publishRecordId: Id;
    objects: Array<{ targetType: string; targetId: Id; publicId: string; linkKind: string }>;
  }): Promise<void>;
  listPublications(candidateId: Id): Promise<ReviewPublication[]>;
}

export interface GraphRef {
  id: Id;
  orgId: Id;
  namespaceId?: Id;
  ontologyId: Id;
  status: string;
  /** Review separation config; absent on legacy directories → defaults. */
  preventSelfReview?: boolean;
  requireReviewerRole?: ReviewerRoleRequirement;
}

export type ReviewerRoleRequirement = "manager" | "owner";

/**
 * Namespace role lookup for reviewer enforcement. Implemented by permission's
 * createNamespaceRolePort; structurally typed so curation stays decoupled.
 */
export interface ReviewerRolePort {
  roleNames(input: {
    orgId: Id;
    namespaceId: Id;
    subjectType: "user" | "api_key";
    subjectId: Id;
  }): Promise<string[]>;
}

/** Implemented by semantic's graph directory adapter. */
export interface GraphDirectory {
  find(orgId: Id, publicId: string): Promise<GraphRef | undefined>;
  /** Review routes resolve config by the candidate's namespace. */
  findByNamespace?(orgId: Id, namespaceId: Id): Promise<GraphRef | undefined>;
}

export type PublishOutcome =
  | {
      status: "published";
      targetType: PublishTarget;
      targetId: Id;
      publicId: string;
      version: number;
      linkKind: "created" | "updated";
      /** Auxiliary objects created/promoted/resolved during publication. */
      related: Array<{
        targetType: PublishTarget;
        targetId: Id;
        publicId: string;
        linkKind: "created" | "updated";
      }>;
      /** Optional so legacy writers without snapshot support stay assignable. */
      snapshotBefore?: GraphObjectSnapshot | null;
      snapshotAfter?: GraphObjectSnapshot | null;
      effectiveOntologyVersionId?: Id | null;
    }
  | { status: "conflict"; existingPublicId: string }
  | { status: "unsupported"; reason: string }
  | { status: "invalid"; errors: CandidateValidationErrorView[] };

/** Deprecation result; snapshot fields optional for legacy writers. */
export interface DeprecateOutcome {
  targetId: Id;
  targetPublicId: string;
  version: number;
  snapshotBefore?: GraphObjectSnapshot | null;
  snapshotAfter?: GraphObjectSnapshot | null;
  effectiveOntologyVersionId?: Id | null;
}

/** Implemented by semantic's publish writer. */
export interface PublicationWriter {
  publish(input: {
    orgId: Id;
    namespaceId: Id;
    createdBy: Id;
    targetType: string;
    payload: Record<string, unknown>;
    confidence: number | null;
    evidenceIds: Id[];
  }): Promise<PublishOutcome>;
  /** Exactly one of targetPublicId / legacy numeric targetId. */
  deprecate(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: string;
    targetPublicId?: string;
    targetId?: Id;
    actorId: Id;
    reason: string;
  }): Promise<DeprecateOutcome | undefined>;
}

export interface NewPublishRecord {
  orgId: Id;
  namespaceId: Id;
  targetType: PublishTarget;
  targetId: Id;
  targetPublicId: string;
  version: number;
  action: PublishAction;
  publishedBy: Id;
  evidenceIds: Id[];
  reason: string;
  snapshotBefore: GraphObjectSnapshot | null;
  snapshotAfter: GraphObjectSnapshot | null;
  effectiveOntologyVersionId: Id | null;
  actorType: PublishRecordActorType;
  auto: boolean;
  policyHash: string | null;
  restoredFrom?: Id | null;
}

/** Restore result from semantic's publish-record restorer (Task 2.5). */
export type RestoreOutcome =
  | { status: "not_found" }
  | { status: "snapshot_unavailable" }
  | { status: "invalid"; errors: CandidateValidationErrorView[] }
  | { status: "conflict"; reason: string }
  | {
      status: "restored";
      record: PublishRecord;
      targetType: PublishTarget;
      targetPublicId: string;
      version: number;
    };

/** Implemented by semantic's createPublishRecordRestorer. */
export interface PublishRecordRestorer {
  restore(input: {
    orgId: Id;
    recordPublicId: string;
    actorId: Id;
    actorType: PublishRecordActorType;
    reason: string;
  }): Promise<RestoreOutcome>;
}

export interface PublishRecordFilters {
  targetType: PublishTarget | undefined;
  targetPublicId: string | undefined;
  action: PublishAction | undefined;
  cursor: Id | undefined;
  limit: number;
}

export interface CurationRepository {
  decide(input: {
    orgId: Id;
    namespaceId: Id;
    candidateId: Id;
    decision: ReviewDecision;
    reason: string;
    decidedBy: Id;
  }): Promise<void>;
  insertPublishRecord(input: NewPublishRecord): Promise<{ id: Id; publicId: string }>;
  listPublishRecords(input: {
    orgId: Id;
    namespaceId: Id;
    targetType?: PublishTarget;
    targetPublicId?: string;
    action?: PublishAction;
    cursor?: Id;
    limit: number;
  }): Promise<{ items: PublishRecord[]; nextCursor: string | null }>;
  findPublishRecord(orgId: Id, publicId: string): Promise<PublishRecord | undefined>;
}
