import { describe, expect, it } from "vitest";
import {
  workflowProfileCreateSchema,
  workflowProfileVersionSchema,
  workflowRunListResponseSchema,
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
