import type { Id } from "@corekg/shared";
import type { PublishAction, PublishRecord, PublishTarget, ReviewDecision } from "../domain/curation.js";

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
}

/** Implemented by semantic's graph directory adapter. */
export interface GraphDirectory {
  find(orgId: Id, publicId: string): Promise<GraphRef | undefined>;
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
    }
  | { status: "conflict"; existingPublicId: string }
  | { status: "unsupported"; reason: string }
  | { status: "invalid"; errors: CandidateValidationErrorView[] };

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
  deprecate(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: string;
    targetPublicId: string;
    actorId: Id;
    reason: string;
  }): Promise<{ targetId: Id; targetPublicId: string; version: number } | undefined>;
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
    limit: number;
  }): Promise<PublishRecord[]>;
}
