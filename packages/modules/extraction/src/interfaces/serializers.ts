import type { Candidate, ExtractionRun } from "../domain/extraction.js";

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

export function candidateResponse(candidate: Candidate): Record<string, unknown> {
  return {
    public_id: candidate.publicId,
    namespace_id: candidate.namespaceId,
    target_type: candidate.targetType,
    payload: candidate.payload,
    confidence: candidate.confidence,
    evidence_count: candidate.evidenceIds.length,
    status: candidate.status,
  };
}