import { describe, expect, it } from "vitest";
import {
  extractionBlockSummarySchema,
  extractionOutputSnapshotRefSchema,
  extractionRunListResponseSchema,
  extractionRunResponseSchema,
  extractionRunSnapshotSchema,
  extractionTriggerRequestSchema,
} from "../src/api/extraction.js";

const snapshot = {
  schema_version: 1,
  document_version_id: "ver1",
  document_content_hash: "a".repeat(64),
  passage_set_hash: "b".repeat(64),
  effective_ontology_version_id: "eov1",
  effective_ontology_content_hash: "c".repeat(64),
  model_profile_id: "mp1",
  model: "gpt-test",
  model_version: "3",
  provider_id: "prov1",
  provider_name: "Test Provider",
  provider_type: "openai_compatible",
  prompt_version: "v1",
  prompt_template_hash: "d".repeat(64),
  rendered_prompt_hash: "e".repeat(64),
  parameters: { temperature: 0, max_tokens: 2000, max_batch_tokens: 4000, max_input_chars: 200000 },
  output_schema_version: 1,
  pipeline_version: "v1",
};

const block = {
  block_index: 0,
  input_hash: "f".repeat(64),
  passage_count: 2,
  status: "succeeded",
  attempt: 1,
  error: "",
  output_content_hash: "1".repeat(64),
};

const run = {
  public_id: "run1",
  namespace_id: 2,
  status: "succeeded",
  block_total: 1,
  block_done: 1,
  failed_blocks: [],
  failures: [],
  error: "",
  created_at: "2026-12-27T00:00:00.000Z",
  updated_at: "2026-12-27T00:00:00.000Z",
  document_id: "doc1",
  document_version_id: "ver1",
  document_title: "Doc",
  prompt_version: "v1",
  model_profile_id: "mp1",
  effective_ontology_version_id: "eov1",
  max_input_chars: 200000,
  retry_count: 0,
  run_snapshot: snapshot,
  output_snapshot_ref: {
    schema_version: 1,
    storage: "block_rows",
    content_hash: "2".repeat(64),
    blocks: [
      { block_index: 0, input_hash: "f".repeat(64), status: "succeeded", output_content_hash: "1".repeat(64) },
    ],
  },
  blocks: [block],
};

describe("extraction contracts", () => {
  it("trigger body is strict and selectors are mutually exclusive", () => {
    expect(extractionTriggerRequestSchema.parse({})).toEqual({});
    expect(
      extractionTriggerRequestSchema.parse({
        document_version_ids: ["ver1"],
        model_profile_id: "mp1",
        prompt_version: "v1",
        max_input_chars: 1000,
      }),
    ).toMatchObject({ document_version_ids: ["ver1"], max_input_chars: 1000 });
    expect(
      extractionTriggerRequestSchema.safeParse({ document_ids: ["doc1"], document_version_ids: ["ver1"] }).success,
    ).toBe(false);
    expect(extractionTriggerRequestSchema.safeParse({ document_ids: [] }).success).toBe(false);
    expect(extractionTriggerRequestSchema.safeParse({ document_ids: [1] }).success).toBe(false);
    expect(extractionTriggerRequestSchema.safeParse({ max_input_chars: 0 }).success).toBe(false);
    expect(extractionTriggerRequestSchema.safeParse({ max_input_chars: 2000001 }).success).toBe(false);
    expect(extractionTriggerRequestSchema.safeParse({ document_id: "doc1" }).success).toBe(false);
  });

  it("snapshot requires every reproducibility field", () => {
    expect(extractionRunSnapshotSchema.safeParse(snapshot).success).toBe(true);
    for (const key of Object.keys(snapshot)) {
      const partial = { ...snapshot } as Record<string, unknown>;
      delete partial[key];
      expect(extractionRunSnapshotSchema.safeParse(partial).success).toBe(false);
    }
    expect(
      extractionRunSnapshotSchema.safeParse({ ...snapshot, schema_version: 2 }).success,
    ).toBe(false);
    expect(
      extractionRunSnapshotSchema.safeParse({ ...snapshot, effective_ontology_version_id: null, effective_ontology_content_hash: null, model_profile_id: null, model: "unresolved", model_version: "unresolved", provider_id: "unresolved", provider_name: "unresolved", provider_type: "unresolved" }).success,
    ).toBe(true);
  });

  it("block summaries and output refs are strict", () => {
    expect(extractionBlockSummarySchema.safeParse(block).success).toBe(true);
    expect(extractionBlockSummarySchema.safeParse({ ...block, status: "paused" }).success).toBe(false);
    expect(extractionBlockSummarySchema.safeParse({ ...block, attempt: 0 }).success).toBe(false);
    expect(extractionBlockSummarySchema.safeParse({ ...block, raw_response: "secret" }).success).toBe(false);
    expect(extractionOutputSnapshotRefSchema.safeParse(run.output_snapshot_ref).success).toBe(true);
    expect(
      extractionOutputSnapshotRefSchema.safeParse({ ...run.output_snapshot_ref, storage: "s3" }).success,
    ).toBe(false);
  });

  it("run response keeps legacy keys and adds snapshot fields", () => {
    expect(extractionRunResponseSchema.safeParse(run).success).toBe(true);
    expect(extractionRunResponseSchema.safeParse({ ...run, status: "paused" }).success).toBe(false);
    expect(extractionRunResponseSchema.safeParse({ ...run, retry_count: -1 }).success).toBe(false);
    // Legacy runs keep an empty snapshot object.
    expect(extractionRunResponseSchema.safeParse({ ...run, run_snapshot: {} }).success).toBe(true);
    expect(extractionRunResponseSchema.safeParse({ ...run, output_snapshot_ref: null }).success).toBe(true);
    expect(extractionRunResponseSchema.safeParse({ ...run, extra: 1 }).success).toBe(false);
    expect(extractionRunListResponseSchema.safeParse({ items: [run], next_cursor: null }).success).toBe(true);
    expect(extractionRunListResponseSchema.safeParse({ items: [run] }).success).toBe(false);
  });
});
