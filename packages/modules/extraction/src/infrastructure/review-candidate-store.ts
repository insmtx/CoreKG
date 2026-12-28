import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Candidate, CandidatePublication, CandidateValidationError } from "../domain/extraction.js";
import { PostgresExtractionRepository } from "./postgres-extraction.repository.js";

export interface ReviewEvidence {
  publicId: string;
  content: string;
  page: number | null;
  documentId: string | null;
}

export interface ReviewPublication {
  targetType: string;
  targetPublicId: string;
  linkKind: string;
  publishRecordPublicId: string | null;
  createdAt: Date;
}

export interface ReviewCandidate extends Candidate {
  evidence: ReviewEvidence[];
  publications: ReviewPublication[];
}

/**
 * Read/decision adapter for the curation module. Curation owns the review
 * tables; extraction owns candidates, so this is the seam between them.
 */
export function createReviewCandidateStore(db: Db): {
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
  setValidationErrors(id: Id, errors: CandidateValidationError[]): Promise<void>;
  recordPublications(input: {
    candidateId: Id;
    publishRecordId: Id;
    objects: Array<{ targetType: string; targetId: Id; publicId: string; linkKind: string }>;
  }): Promise<void>;
  listPublications(candidateId: Id): Promise<ReviewPublication[]>;
} {
  const repository = new PostgresExtractionRepository(db);

  const withDetails = async (candidates: Candidate[]): Promise<ReviewCandidate[]> => {
    if (candidates.length === 0) {
      return [];
    }
    const orgId = candidates[0]!.orgId;
    const namespaceId = candidates[0]!.namespaceId;
    const ids = [...new Set(candidates.flatMap((candidate) => candidate.evidenceIds))];
    const evidence = await repository.evidenceByIds(orgId, namespaceId, ids);
    const publications = await Promise.all(
      candidates.map((candidate) => repository.listPublications(candidate.id)),
    );
    return candidates.map((candidate, index) => ({
      ...candidate,
      evidence: candidate.evidenceIds.flatMap((id) => {
        const item = evidence.get(id);
        return item === undefined ? [] : [item];
      }),
      publications: publications[index]!.map(toReviewPublication),
    }));
  };

  return {
    list: async (input) => {
      const page = await repository.listCandidatesForNamespace({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        ...(input.status === undefined ? {} : { status: input.status as Candidate["status"] }),
        ...(input.targetType === undefined
          ? {}
          : { targetType: input.targetType as Candidate["targetType"] }),
        ...(input.hasValidationErrors === undefined
          ? {}
          : { hasValidationErrors: input.hasValidationErrors }),
        ...(input.minConfidence === undefined ? {} : { minConfidence: input.minConfidence }),
        ...(input.maxConfidence === undefined ? {} : { maxConfidence: input.maxConfidence }),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        limit: input.limit,
      });
      return { items: await withDetails(page.items), nextCursor: page.nextCursor };
    },
    find: async (orgId, publicId) => {
      const candidate = await repository.findCandidateByPublicId(orgId, publicId);
      if (candidate === undefined) return undefined;
      const [wrapped] = await withDetails([candidate]);
      return wrapped;
    },
    setStatus: (id, status) =>
      repository.setCandidateStatus(id, status as Candidate["status"]),
    setValidationErrors: (id, errors) => repository.setValidationErrors(id, errors),
    recordPublications: async (input) => {
      await repository.recordPublications(
        input.objects.map((object) => ({
          candidateId: input.candidateId,
          targetType: object.targetType as Candidate["targetType"],
          targetId: object.targetId,
          targetPublicId: object.publicId,
          linkKind: object.linkKind as CandidatePublication["linkKind"],
          publishRecordId: input.publishRecordId,
        })),
      );
    },
    listPublications: async (candidateId) =>
      (await repository.listPublications(candidateId)).map(toReviewPublication),
  };
}

function toReviewPublication(publication: CandidatePublication): ReviewPublication {
  return {
    targetType: publication.targetType,
    targetPublicId: publication.targetPublicId,
    linkKind: publication.linkKind,
    publishRecordPublicId: publication.publishRecordPublicId,
    createdAt: publication.createdAt,
  };
}
