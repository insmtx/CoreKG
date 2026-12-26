import { describe, expect, it } from "vitest";
import {
  resolutionCandidateSchema,
  resolutionExplanationSchema,
  resolutionGenerateRequestSchema,
  resolutionGenerateResponseSchema,
  resolutionLlmResultSchema,
} from "../src/api/resolution.js";

const judgment = {
  decision: "same",
  confidence: 0.9,
  supporting_evidence: ["same city"],
  contradicting_evidence: [],
  reason: "likely the same person",
};

describe("resolution contracts", () => {
  it("requires every LLM judgment field", () => {
    expect(resolutionLlmResultSchema.safeParse(judgment).success).toBe(true);
    for (const key of Object.keys(judgment)) {
      const partial = { ...judgment } as Record<string, unknown>;
      delete partial[key];
      expect(resolutionLlmResultSchema.safeParse(partial).success).toBe(false);
    }
    expect(
      resolutionLlmResultSchema.safeParse({ ...judgment, decision: "maybe" }).success,
    ).toBe(false);
    expect(
      resolutionLlmResultSchema.safeParse({ ...judgment, confidence: 1.2 }).success,
    ).toBe(false);
  });

  it("validates a full explanation with degraded layers", () => {
    const explanation = {
      schema_version: 1,
      method: "property",
      score: 0.6,
      layers: [
        { layer: 1, method: "exact_name", score: null, evidence: [] },
        { layer: 4, method: "embedding", score: null, evidence: [], skipped_reason: "embedding_lookup_unavailable" },
        { layer: 6, method: "llm", score: 0.69, evidence: ["same city"] },
      ],
      negative_evidence: ["property 'note' conflicts"],
      llm: judgment,
      degraded: ["embedding_lookup_unavailable"],
    };
    expect(resolutionExplanationSchema.safeParse(explanation).success).toBe(true);
    expect(resolutionExplanationSchema.safeParse({ ...explanation, llm: undefined }).success).toBe(false);
    expect(resolutionExplanationSchema.safeParse({ ...explanation, method: "manual" }).success).toBe(false);
  });

  it("generate body is strict and defaults force to absent", () => {
    expect(resolutionGenerateRequestSchema.parse({})).toEqual({});
    expect(resolutionGenerateRequestSchema.parse({ force: true })).toEqual({ force: true });
    expect(resolutionGenerateRequestSchema.safeParse({ force: "yes" }).success).toBe(false);
    expect(resolutionGenerateRequestSchema.safeParse({ forse: true }).success).toBe(false);
  });

  it("generate response and candidate list item shapes", () => {
    expect(
      resolutionGenerateResponseSchema.parse({ created: 1, updated: 0, skipped: 2, queued: true }),
    ).toEqual({ created: 1, updated: 0, skipped: 2, queued: true });
    expect(
      resolutionGenerateResponseSchema.safeParse({ created: -1, updated: 0, skipped: 0, queued: true }).success,
    ).toBe(false);
    const candidate = {
      public_id: "res1",
      entity_a: "ent1",
      entity_b: "ent2",
      score: 1,
      method: "exact_name",
      status: "proposed",
      explanation: null,
      match_input_hash: null,
      matcher_version: null,
      prompt_version: null,
    };
    expect(resolutionCandidateSchema.safeParse(candidate).success).toBe(true);
    expect(resolutionCandidateSchema.safeParse({ ...candidate, status: "merged" }).success).toBe(false);
  });
});
