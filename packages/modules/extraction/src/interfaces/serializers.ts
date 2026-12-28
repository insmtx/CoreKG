import type {
  Candidate,
  CandidateEvidence,
  CandidatePublication,
  CandidateView,
  ExtractionRun,
  SourceCandidateView,
} from "../domain/extraction.js";
import type { EvidenceSpan } from "@corekg/contracts";

export function runResponse(run: ExtractionRun): Record<string, unknown> {
  return {
    public_id: run.publicId,
    namespace_id: run.namespaceId,
    status: run.status,
    block_total: run.blockTotal,
    block_done: run.blockDone,
    failed_blocks: run.failedBlocks,
    failures: run.failures,
    error: run.error,
    created_at: run.createdAt.toISOString(),
    updated_at: run.updatedAt.toISOString(),
    document_id: run.documentPublicId,
    document_version_id: run.documentVersionPublicId,
    document_title: run.documentTitle,
    prompt_version: run.promptVersion,
    model_profile_id: run.modelProfilePublicId,
    effective_ontology_version_id: run.effectiveOntologyPublicId,
    max_input_chars: run.maxInputChars,
    retry_count: run.retryCount,
    run_snapshot: run.runSnapshot,
    output_snapshot_ref: run.outputSnapshotRef,
    blocks: run.blocks.map((block) => ({
      block_index: block.blockIndex,
      input_hash: block.inputHash,
      passage_count: block.passageIds.length,
      status: block.status,
      attempt: block.attempt,
      error: block.error,
      output_content_hash: block.outputContentHash,
    })),
  };
}

export function candidateResponse(
  candidate: Candidate,
  evidence: CandidateEvidence[] = [],
): Record<string, unknown> {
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
    evidence_spans: (candidate.payload as { evidence_spans?: EvidenceSpan[] }).evidence_spans ?? [],
    evidence: evidence.map(evidenceResponse),
    evidence_count: candidate.evidenceIds.length,
  };
}

export function candidateDetailResponse(
  view: CandidateView,
  publications: CandidatePublication[],
): Record<string, unknown> {
  return {
    ...candidateResponse(view, view.evidence),
    publications: publications.map(publicationResponse),
  };
}

export function publicationResponse(publication: CandidatePublication): Record<string, unknown> {
  return {
    target_type: publication.targetType,
    target_public_id: publication.targetPublicId,
    link_kind: publication.linkKind,
    publish_record_public_id: publication.publishRecordPublicId,
    created_at: publication.createdAt.toISOString(),
  };
}

export function sourceCandidateResponse(item: SourceCandidateView): Record<string, unknown> {
  return {
    candidate_public_id: item.candidatePublicId,
    run_public_id: item.runPublicId,
    target_type: item.targetType,
    target_public_id: item.targetPublicId,
    link_kind: item.linkKind,
    publish_record_public_id: item.publishRecordPublicId,
    created_at: item.createdAt.toISOString(),
  };
}

function evidenceResponse(evidence: CandidateEvidence): Record<string, unknown> {
  return {
    public_id: evidence.publicId,
    content: evidence.content,
    page: evidence.page,
    document_id: evidence.documentId,
  };
}