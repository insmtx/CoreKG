import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Candidate } from "../domain/extraction.js";
import { PostgresExtractionRepository } from "./postgres-extraction.repository.js";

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

interface EvidenceRow {
  id: string;
  public_id: string;
  content: string;
  page: number | null;
  document_public_id: string | null;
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
    minConfidence: number | undefined;
    maxConfidence: number | undefined;
    limit: number;
  }): Promise<ReviewCandidate[]>;
  find(orgId: Id, publicId: string): Promise<ReviewCandidate | undefined>;
  setStatus(id: Id, status: string): Promise<void>;
} {
  const repository = new PostgresExtractionRepository(db);

  const withEvidence = async (
    orgId: Id,
    namespaceId: Id,
    candidates: Candidate[],
  ): Promise<ReviewCandidate[]> => {
    const ids = [...new Set(candidates.flatMap((candidate) => candidate.evidenceIds))];
    const map = new Map<Id, ReviewEvidence>();
    if (ids.length > 0) {
      const result = await sql<EvidenceRow>`
        select ev.id, ev.public_id, ev.content, ev.page, d.public_id as document_public_id
        from evidences ev
        left join documents d on d.id = ev.document_id
        where ev.org_id = ${orgId}
          and coalesce(ev.namespace_id, ev.space_id) = ${namespaceId}
          and ev.status = 'active'
          and ev.id = any(${ids}::bigint[])
      `.execute(db);
      for (const row of result.rows) {
        map.set(Number(row.id), {
          publicId: row.public_id,
          content: row.content,
          page: row.page,
          documentId: row.document_public_id,
        });
      }
    }
    return candidates.map((candidate) => ({
      ...candidate,
      evidence: candidate.evidenceIds.flatMap((id) => {
        const item = map.get(id);
        return item === undefined ? [] : [item];
      }),
    }));
  };

  return {
    list: async (input) => {
      const candidates = await repository.listCandidatesForNamespace({
        ...input,
        status: input.status as Candidate["status"] | undefined,
      });
      return withEvidence(input.orgId, input.namespaceId, candidates);
    },
    find: async (orgId, publicId) => {
      const candidate = await repository.findCandidateByPublicId(orgId, publicId);
      if (candidate === undefined) return undefined;
      const [wrapped] = await withEvidence(orgId, candidate.namespaceId, [candidate]);
      return wrapped;
    },
    setStatus: (id, status) =>
      repository.setCandidateStatus(id, status as Candidate["status"]),
  };
}
