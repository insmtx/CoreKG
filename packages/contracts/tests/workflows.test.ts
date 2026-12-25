import { describe, expect, it } from "vitest";
import {
  workflowProfileCreateSchema,
  workflowProfileVersionSchema,
  workflowRunListResponseSchema,
  workflowStepResponseSchema,
} from "../src/index.js";

const parserStage = {
  kind: "parser",
  plugin: "parser-router@1.0.0",
  config: { chain: ["plaintext"] },
};

describe("workflow contracts", () => {
  it("validates profile create input", () => {
    expect(
      workflowProfileCreateSchema.safeParse({
        namespace_id: "ns1",
        name: "默认流程",
        content_kind: "text",
        stages: [parserStage],
      }).success,
    ).toBe(true);
    expect(
      workflowProfileCreateSchema.safeParse({
        namespace_id: "ns1",
        name: "默认流程",
        stages: [],
      }).success,
    ).toBe(false);
    expect(
      workflowProfileCreateSchema.safeParse({
        namespace_id: "ns1",
        name: "默认流程",
        stages: [{ kind: "source", plugin: "x@1", config: {} }],
      }).success,
    ).toBe(false);
  });

  it("validates version input with stages", () => {
    expect(
      workflowProfileVersionSchema.safeParse({ namespace_id: "ns1", stages: [parserStage] })
        .success,
    ).toBe(true);
    expect(
      workflowProfileVersionSchema.safeParse({
        namespace_id: "ns1",
        stages: [{ ...parserStage, plugin: "" }],
      }).success,
    ).toBe(false);
  });

  it("defaults profile purpose to document_ingestion and accepts known purposes", () => {
    const base = { namespace_id: "ns1", name: "默认流程", stages: [parserStage] };
    const created = workflowProfileCreateSchema.safeParse(base);
    expect(created.success).toBe(true);
    expect(created.data?.purpose).toBe("document_ingestion");
    expect(workflowProfileCreateSchema.safeParse({ ...base, purpose: "custom" }).success).toBe(
      true,
    );
    expect(
      workflowProfileCreateSchema.safeParse({ ...base, purpose: "document_parsing" }).success,
    ).toBe(true);
    expect(workflowProfileCreateSchema.safeParse({ ...base, purpose: "unknown" }).success).toBe(
      false,
    );

    const version = { namespace_id: "ns1", stages: [parserStage] };
    const parsedVersion = workflowProfileVersionSchema.safeParse(version);
    expect(parsedVersion.success).toBe(true);
    expect(parsedVersion.data?.purpose).toBe("document_ingestion");
    expect(workflowProfileVersionSchema.safeParse({ ...version, purpose: "custom" }).success).toBe(
      true,
    );
    expect(
      workflowProfileVersionSchema.safeParse({ ...version, purpose: "unknown" }).success,
    ).toBe(false);
  });

  it("defaults step attempts and artifacts for older responses", () => {
    const step = {
      id: "s1",
      step_no: 1,
      kind: "parser",
      plugin: "parser-router@1.0.0",
      plugin_version: "1.0.0",
      config: {},
      config_hash: "",
      status: "succeeded",
      input: {},
      output: {},
      error: "",
    };
    const parsed = workflowStepResponseSchema.parse(step);
    expect(parsed.duration_ms).toBe(0);
    expect(parsed.attempt_count).toBe(0);
    expect(parsed.attempts).toEqual([]);
    expect(parsed.artifacts).toEqual({ input: [], output: [] });
    expect(
      workflowStepResponseSchema.safeParse({
        ...step,
        duration_ms: 12,
        attempt_count: 2,
        attempts: [
          {
            attempt_no: 1,
            status: "failed",
            error: "boom",
            started_at: "2026-01-01T00:00:00.000Z",
            finished_at: "2026-01-01T00:00:01.000Z",
            lease_expires_at: null,
          },
        ],
        artifacts: {
          input: [
            {
              key: "document_version",
              type: "corekg.document.version",
              schema_version: "1.0",
              cardinality: "one",
              value: { document_version_id: "1" },
            },
          ],
          output: [
            {
              key: "ir",
              type: "corekg.document.ir",
              schema_version: "1.0",
              cardinality: "one",
              value: { ir_uri: "file:///ir.json" },
            },
          ],
        },
      }).success,
    ).toBe(true);
  });

  it("validates run list responses", () => {
    expect(
      workflowRunListResponseSchema.safeParse({
        items: [
          {
            id: "run1",
            status: "succeeded",
            current_step: 1,
            error: "",
            profile_id: "p1",
            profile_name: "默认流程",
            profile_version: 1,
            document_id: "d1",
            document_title: "a.txt",
            started_at: "2026-01-01T00:00:00.000Z",
            finished_at: "2026-01-01T00:00:01.000Z",
          },
        ],
        total: 1,
        offset: 0,
        limit: 20,
      }).success,
    ).toBe(true);
  });
});
