import type { PublishRecord, ReviewCandidate } from "../application/ports.js";
import type { ApproveResult } from "../application/curation-service.js";
import { publishRecordDiff } from "../application/publish-record-service.js";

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
    evidence_count: candidate.evidence.length,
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

/** Public DTO: no numeric ids, no evidence ids, no namespace on the wire. */
export function publishRecordResponse(record: PublishRecord): Record<string, unknown> {
  return {
    public_id: record.publicId,
    target_type: record.targetType,
    target_public_id: record.targetPublicId,
    version: record.version,
    action: record.action,
    changed_by: record.changedByPublicId,
    reason: record.reason,
    created_at: record.createdAt.toISOString(),
    effective_ontology_version_id: record.effectiveOntologyPublicId,
    actor_type: record.actorType,
    auto: record.auto,
    policy_hash: record.policyHash,
    restored_from: record.restoredFromPublicId,
  };
}

export function publishRecordDetailResponse(record: PublishRecord): Record<string, unknown> {
  return {
    ...publishRecordResponse(record),
    snapshot_before: record.snapshotBefore,
    snapshot_after: record.snapshotAfter,
    diff: publishRecordDiff(record.snapshotBefore, record.snapshotAfter),
  };
}
