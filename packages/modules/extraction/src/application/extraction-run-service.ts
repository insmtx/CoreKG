import type { Id } from "@corekg/shared";
import { batchPassages } from "./extraction-runner.js";
import {
  buildExtractionMessages,
  canonicalHash,
  EXTRACTION_PROMPT_TEMPLATE_V1,
  sha256Hex,
} from "./extraction-output.js";
import type {
  ExtractionModelProfile,
  ExtractionModelProvider,
  OntologyVocabulary,
  PassageRecord,
  VersionTarget,
} from "./ports.js";

export const DEFAULT_MAX_INPUT_CHARS = 200000;
export const MAX_INPUT_CHARS_LIMIT = 2000000;
export const EXTRACTION_TEMPERATURE = 0;
export const EXTRACTION_MAX_TOKENS = 2000;
export const EXTRACTION_MAX_BATCH_TOKENS = 4000;

/** Reproducible input snapshot persisted as `run_snapshot` (schema_version 1). */
export type ExtractionRunSnapshot = {
  schema_version: 1;
  document_version_id: string;
  document_content_hash: string;
  passage_set_hash: string;
  effective_ontology_version_id: string | null;
  effective_ontology_content_hash: string | null;
  model_profile_id: string | null;
  model: string;
  model_version: string;
  provider_id: string;
  provider_name: string;
  provider_type: string;
  prompt_version: string;
  prompt_template_hash: string;
  rendered_prompt_hash: string;
  parameters: {
    temperature: number;
    max_tokens: number;
    max_batch_tokens: number;
    max_input_chars: number;
  };
  output_schema_version: 1;
  pipeline_version: string;
};

export interface PlannedBlock {
  blockIndex: number;
  inputHash: string;
  passageIds: Id[];
  status: "queued" | "skipped_budget";
}

export interface PlannedRun {
  blocks: PlannedBlock[];
  passageSetHash: string;
  renderedPromptHash: string;
}

/**
 * Plans blocks at trigger time: token-batched passages, canonical rendered
 * input hashes, and the cumulative code-point budget. Once a block would
 * exceed the budget, it and every following block are skipped.
 */
export function planExtractionRun(input: {
  passages: PassageRecord[];
  vocabulary: OntologyVocabulary;
  maxInputChars: number;
}): PlannedRun {
  const batches = batchPassages(input.passages, EXTRACTION_MAX_BATCH_TOKENS);
  const messages = batches.map((batch) => buildExtractionMessages(input.vocabulary, batch));
  const blocks: PlannedBlock[] = [];
  let used = 0;
  let exceeded = false;
  for (const [index, batch] of batches.entries()) {
    const chars = batch.reduce((sum, passage) => sum + [...passage.content].length, 0);
    const skipped = exceeded || used + chars > input.maxInputChars;
    if (skipped) {
      exceeded = true;
    } else {
      used += chars;
    }
    blocks.push({
      blockIndex: index,
      inputHash: canonicalHash(messages[index]),
      passageIds: batch.map((passage) => passage.id),
      status: skipped ? "skipped_budget" : "queued",
    });
  }
  return {
    blocks,
    passageSetHash: canonicalHash(
      input.passages.map((passage) => ({
        public_id: passage.publicId,
        content_hash: sha256Hex(passage.content),
      })),
    ),
    renderedPromptHash: canonicalHash(messages),
  };
}

export function buildRunSnapshot(input: {
  target: VersionTarget;
  plan: PlannedRun;
  promptVersion: string;
  pipelineVersion: string;
  maxInputChars: number;
  /** Requested public id when no directory could resolve it; null otherwise. */
  requestedProfilePublicId: string | null;
  profile: ExtractionModelProfile | null;
  provider: ExtractionModelProvider | null;
}): ExtractionRunSnapshot {
  const unresolved = "unresolved";
  return {
    schema_version: 1,
    document_version_id: input.target.versionPublicId,
    document_content_hash: input.target.contentHash,
    passage_set_hash: input.plan.passageSetHash,
    effective_ontology_version_id: input.target.effectiveOntologyPublicId,
    effective_ontology_content_hash: input.target.effectiveOntologyContentHash,
    model_profile_id: input.profile?.publicId ?? input.requestedProfilePublicId,
    model: input.profile !== null && input.provider !== null ? input.profile.model : unresolved,
    model_version:
      input.profile !== null && input.provider !== null ? String(input.profile.version) : unresolved,
    provider_id:
      input.profile !== null && input.provider !== null ? input.provider.publicId : unresolved,
    provider_name:
      input.profile !== null && input.provider !== null ? input.provider.name : unresolved,
    provider_type:
      input.profile !== null && input.provider !== null ? input.provider.type : unresolved,
    prompt_version: input.promptVersion,
    prompt_template_hash: sha256Hex(EXTRACTION_PROMPT_TEMPLATE_V1),
    rendered_prompt_hash: input.plan.renderedPromptHash,
    parameters: {
      temperature: EXTRACTION_TEMPERATURE,
      max_tokens: EXTRACTION_MAX_TOKENS,
      max_batch_tokens: EXTRACTION_MAX_BATCH_TOKENS,
      max_input_chars: input.maxInputChars,
    },
    output_schema_version: 1,
    pipeline_version: input.pipelineVersion,
  };
}