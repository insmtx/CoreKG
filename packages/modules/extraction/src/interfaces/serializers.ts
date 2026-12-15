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
