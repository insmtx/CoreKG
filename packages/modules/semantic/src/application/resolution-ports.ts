import type { Id } from "@corekg/shared";
import type { CandidateExplanation } from "../domain/resolution-match.js";
import type { KnowledgeStatus } from "../domain/status.js";
import type { EntityRepository, ReadAcl } from "./ports.js";

export type CandidateStatus = "proposed" | "accepted" | "rejected";

/**
 * Public-safe entity snapshot for side-by-side candidate comparison. Only
 * readable entities reach this shape; unreadable pairs are excluded from the
 * list entirely (fail-closed, pushed into SQL).
 */
export interface ResolutionEntitySummary {
  publicId: string;
  name: string;
  classKey: string | null;
  className: string;
  aliases: string[];
  properties: Record<string, unknown>;
  status: KnowledgeStatus;
  mergedInto: string | null;
}

/** Public view; only entity public ids cross the API boundary. */
export interface ResolutionCandidateView {
  publicId: string;
  entityA: string;
  entityB: string;
  entityASummary: ResolutionEntitySummary;
  entityBSummary: ResolutionEntitySummary;
  score: number;
  method: string;
  status: CandidateStatus;
  explanation: CandidateExplanation | null;
  matchInputHash: string | null;
  matcherVersion: string | null;
  promptVersion: string | null;
  /** Decision audit; `decidedBy` is the user's public id, never the internal id. */
  decidedAt: string | null;
  decidedBy: string | null;
  reason: string | null;
}

/** Human decision audit persisted with a status change. */
export interface CandidateDecision {
  decidedBy: Id;
  reason: string;
}

export interface UpsertCandidateInput {
  orgId: Id;
  namespaceId: Id;
  entityA: Id;
  entityB: Id;
  explanation: CandidateExplanation;
  /** Revives a rejected candidate and clears its decision audit. */
  force: boolean;
}

/** Internal pair used by merge/reject. */
export interface ResolutionCandidateRecord {
  id: Id;
  publicId: string;
  namespaceId: Id;
  entityA: Id;
  entityB: Id;
  status: CandidateStatus;
}

export interface EntityNameHit {
  id: Id;
  version: number;
  mergedInto: Id | null;
}

export interface MergeAudit {
  orgId: Id;
  namespaceId: Id;
  canonicalId: Id;
  mergedId: Id;
  mergedBy: Id;
  reason: string;
}

export interface SplitAudit {
  orgId: Id;
  namespaceId: Id;
  sourceEntityId: Id;
  splitIds: Id[];
  operator: Id;
  reason: string;
}

/** A transaction-bound repository. Repositories never open transactions themselves. */
export interface ResolutionRepository {
  listCandidates(input: {
    orgId: Id;
    namespaceId: Id;
    limit: number;
    /** Defaults to proposed-only; decided candidates are queried explicitly. */
    status?: CandidateStatus;
  } & ReadAcl): Promise<ResolutionCandidateView[]>;
  findCandidate(orgId: Id, publicId: string): Promise<ResolutionCandidateRecord | undefined>;
  /**
   * Blocking pairs that could hit a cascade layer: equal names, overlapping
   * aliases, shared equal property values or shared published neighbors.
   * Both sides live; ordered entity_a < entity_b. `entityId` scopes to pairs
   * touching that entity.
   */
  listBlockingPairs(orgId: Id, namespaceId: Id, entityId?: Id): Promise<Array<{ entityA: Id; entityB: Id }>>;
  /** Repeat-hit rule in `decideCandidateUpsert`; never changes entity rows. */
  upsertCandidate(input: UpsertCandidateInput): Promise<"created" | "updated" | "skipped">;
  markCandidate(candidateId: Id, status: CandidateStatus, decision?: CandidateDecision): Promise<void>;
  /** Optimistic: fails when the row's version moved or it is already merged. */
  setMergedInto(input: {
    entityId: Id;
    canonicalId: Id;
    expectedVersion: number;
  }): Promise<boolean>;
  insertMerge(audit: MergeAudit): Promise<void>;
  insertSplit(audit: SplitAudit): Promise<void>;
  findByName(input: {
    namespaceId: Id;
    classId: Id;
    normalizedName: string;
  }): Promise<EntityNameHit[]>;
}

export interface ResolutionScope {
  resolutions: ResolutionRepository;
  entities: EntityRepository;
}

export interface ResolutionTransactions {
  run<T>(fn: (scope: ResolutionScope) => Promise<T>): Promise<T>;
  /** Serializes candidate generation per namespace with a PG advisory xact lock. */
  runExclusive<T>(namespaceId: Id, fn: (scope: ResolutionScope) => Promise<T>): Promise<T>;
}
