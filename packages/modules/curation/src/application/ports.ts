import type { Id } from "@corekg/shared";
import type { PublishAction, PublishRecord, PublishTarget, ReviewDecision } from "../domain/curation.js";

export interface ReviewEvidence {
  publicId: string;
  content: string;
  page: number | null;
  documentId: string | null;
}

export interface ReviewCandidate {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  targetType: string;
  payload: unknown;
  confidence: number | null;
  evidenceIds: Id[];
  evidence: ReviewEvidence[];
  status: string;
}

export interface ReviewFilters {
  targetType: string | undefined;
  minConfidence: number | undefined;
  maxConfidence: number | undefined;
  limit: number;
}

/** Implemented by extraction; curation never imports its tables. */
export interface CandidateStore {
  list(input: {
    orgId: Id;
    namespaceId: Id;
    status: string | undefined;
    targetType: string | undefined;
    minConfidence: number | undefined;
    maxConfidence: number | undefined;
    limit: number;
  }): Promise<ReviewCandidate[]>;
  find(orgId: Id, publicId: string): Promise<ReviewCandidate | undefined>;
  setStatus(id: Id, status: string): Promise<void>;
}

export interface GraphRef {
  id: Id;
  orgId: Id;
  namespaceId?: Id;
  /** @deprecated use namespaceId */
  spaceId?: Id;
  ontologyId: Id;
  status: string;
}

/** Implemented by semantic's graph directory adapter. */
export interface GraphDirectory {
  find(orgId: Id, publicId: string): Promise<GraphRef | undefined>;
}

export type PublishOutcome =
  | { status: "published"; targetType: PublishTarget; targetId: Id; publicId: string }
  | { status: "conflict"; existingPublicId: string }
  | { status: "unsupported"; reason: string };

/** Implemented by semantic's publish writer. */
export interface PublicationWriter {
  publish(input: {
    orgId: Id;
    namespaceId: Id;
    /** @deprecated mirrors namespaceId during the namespace expand window */
    spaceId: Id;
    createdBy: Id;
    targetType: string;
    payload: Record<string, unknown>;
    confidence: number | null;
    evidenceIds: Id[];
  }): Promise<PublishOutcome>;
  deprecate(input: {
    orgId: Id;
    namespaceId: Id;
    /** @deprecated mirrors namespaceId during the namespace expand window */
    spaceId: Id;
    targetType: string;
    targetPublicId: string;
  }): Promise<{ targetId: Id; targetPublicId: string } | undefined>;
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
  insertPublishRecord(input: NewPublishRecord): Promise<void>;
  listPublishRecords(input: {
    orgId: Id;
    namespaceId: Id;
    limit: number;
  }): Promise<PublishRecord[]>;
}
