import type { Id } from "@corekg/shared";
import type { EntityRepository } from "./ports.js";

export type CandidateStatus = "proposed" | "accepted" | "rejected";

/** Public view; only entity public ids cross the API boundary. */
export interface ResolutionCandidateView {
  publicId: string;
  entityA: string;
  entityB: string;
  score: number;
  method: string;
  status: CandidateStatus;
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
  listCandidates(input: { orgId: Id; namespaceId: Id; limit: number }): Promise<ResolutionCandidateView[]>;
  findCandidate(orgId: Id, publicId: string): Promise<ResolutionCandidateRecord | undefined>;
  /** Live/merged pairs with the same normalized name and class; returns rows inserted. */
  generateCandidates(orgId: Id, namespaceId: Id): Promise<number>;
  markCandidate(candidateId: Id, status: CandidateStatus): Promise<void>;
  /** Optimistic: fails when the row's version moved or it is already merged. */
  setMergedInto(input: {
    entityId: Id;
    canonicalId: Id;
    expectedVersion: number;
  }): Promise<boolean>;
  clearMergedInto(input: { entityId: Id; expectedVersion: number }): Promise<boolean>;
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
}
