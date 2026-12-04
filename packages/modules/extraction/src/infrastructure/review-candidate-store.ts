import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Candidate } from "../domain/extraction.js";
import { PostgresExtractionRepository } from "./postgres-extraction.repository.js";

export interface ReviewCandidate {
  id: Id;
  publicId: string;
  orgId: Id;
  spaceId: Id;
  targetType: string;
  payload: unknown;
  confidence: number | null;
  evidenceIds: Id[];
  status: string;
}

/**
 * Read/decision adapter for the curation module. Curation owns the review
 * tables; extraction owns candidates, so this is the seam between them.
 */
export function createReviewCandidateStore(db: Db): {
  list(input: {
    orgId: Id;
    spaceId: Id;
    status: string | undefined;
    limit: number;
  }): Promise<ReviewCandidate[]>;
  find(orgId: Id, publicId: string): Promise<ReviewCandidate | undefined>;
  setStatus(id: Id, status: string): Promise<void>;
} {
  const repository = new PostgresExtractionRepository(db);
  return {
    list: (input) =>
      repository.listCandidatesForSpace({
        ...input,
        status: input.status as Candidate["status"] | undefined,
      }),
    find: (orgId, publicId) => repository.findCandidateByPublicId(orgId, publicId),
    setStatus: (id, status) =>
      repository.setCandidateStatus(id, status as Candidate["status"]),
  };
}
