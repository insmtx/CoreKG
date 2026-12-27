import type { PublishRecord } from "../domain/curation.js";
import type { ReviewCandidate } from "../application/ports.js";
import type { ApproveResult } from "../application/curation-service.js";

export function reviewCandidateResponse(candidate: ReviewCandidate): Record<string, unknown> {
  return {
    public_id: candidate.publicId,
    namespace_id: candidate.namespaceId,
    run_id: candidate.runPublicId,
    target_type: candidate.targetType,
    payload: candidate.payload,
    confidence: candidate.confidence,
    status: candidate.status,
    version: candidate.version,
    validation_errors: candidate.validationErrors,
    edited_by: candidate.editedByPublicId,
    edited_at: candidate.editedAt === null ? null : candidate.editedAt.toISOString(),
    effective_ontology_version_id: candidate.effectiveOntologyPublicId,
    evidence_spans:
      (candidate.payload as { evidence_spans?: unknown[] } | null)?.evidence_spans ?? [],
    evidence: candidate.evidence.map((item) => ({
      public_id: item.publicId,
      content: item.content,
      page: item.page,
      document_id: item.documentId,
    })),
    publications: candidate.publications.map((item) => ({
      target_type: item.targetType,
      target_public_id: item.targetPublicId,
      link_kind: item.linkKind,
      publish_record_public_id: item.publishRecordPublicId,
      created_at: item.createdAt.toISOString(),
    })),
  };
}

export function approveResultResponse(result: ApproveResult): Record<string, unknown> {
  return {
    decision: result.decision,
    target_type: result.targetType,
    target_public_id: result.targetPublicId,
    reason: result.reason,
  };
}

export function publishRecordResponse(record: PublishRecord): Record<string, unknown> {
  return {
    public_id: record.publicId,
    namespace_id: record.namespaceId,
    target_type: record.targetType,
    target_id: record.targetId,
    target_public_id: record.targetPublicId,
    version: record.version,
    action: record.action,
    published_by: record.publishedBy,
    evidence_ids: record.evidenceIds,
    reason: record.reason,
    created_at: record.createdAt.toISOString(),
  };
}
