import { describe, expect, it } from "vitest";
import {
  MEMORY_SCOPES,
  MEMORY_STATUSES,
  MEMORY_TYPES,
  memoryCorrectSchema,
  memoryCreateSchema,
  memoryExportResponseSchema,
  memoryItemResponseSchema,
  memoryRecallResponseSchema,
  memoryRecallSchema,
} from "../src/index.js";

const item = {
  id: "mem_01h8x9",
  scope_type: "user",
  memory_type: "episodic",
  content: "user prefers dark mode",
  structured: {},
  importance: 0.5,
  confidence: 0.5,
  sensitivity: "internal",
  provenance: { message_ids: ["msg_1"] },
  status: "active",
  expires_at: null,
  created_at: "2026-12-20T00:00:00.000Z",
  updated_at: "2026-12-20T00:00:00.000Z",
};

describe("memory contracts", () => {
  it("mirrors the domain enums", () => {
    expect(MEMORY_SCOPES).toEqual(["user", "user_agent", "agent", "namespace"]);
    expect(MEMORY_TYPES).toEqual(["episodic", "semantic", "procedural", "summary"]);
    expect(MEMORY_STATUSES).toEqual(["active", "superseded", "archived", "forgotten"]);
  });

  it("validates create payloads and rejects bad scopes/types/bounds", () => {
    const base = { scope_type: "user", memory_type: "episodic", content: "prefers X" };
    expect(memoryCreateSchema.safeParse(base).success).toBe(true);
    expect(memoryCreateSchema.safeParse({ ...base, importance: 0, confidence: 1 }).success).toBe(true);
    expect(memoryCreateSchema.safeParse({ ...base, importance: 1.01 }).success).toBe(false);
    expect(memoryCreateSchema.safeParse({ ...base, confidence: -0.1 }).success).toBe(false);
    expect(memoryCreateSchema.safeParse({ ...base, scope_type: "team" }).success).toBe(false);
    expect(memoryCreateSchema.safeParse({ ...base, memory_type: "core" }).success).toBe(false);
    expect(memoryCreateSchema.safeParse({ ...base, sensitivity: "secret" }).success).toBe(false);
    expect(memoryCreateSchema.safeParse({ ...base, content: "" }).success).toBe(false);
    expect(memoryCreateSchema.safeParse({ ...base, content: "x".repeat(20001) }).success).toBe(false);
  });

  it("recall query bounds with optional scopes and agent_id", () => {
    expect(memoryRecallSchema.safeParse({ query: "prefs" }).success).toBe(true);
    expect(memoryRecallSchema.safeParse({ query: "prefs", scopes: ["user", "namespace"] }).success).toBe(true);
    expect(
      memoryRecallSchema.safeParse({ query: "prefs", scopes: ["user_agent"], agent_id: "agt_01" }).success,
    ).toBe(true);
    expect(memoryRecallSchema.safeParse({ query: "prefs", top_k: 1 }).success).toBe(true);
    expect(memoryRecallSchema.safeParse({ query: "prefs", top_k: 100 }).success).toBe(true);
    expect(memoryRecallSchema.safeParse({ query: "prefs", top_k: 101 }).success).toBe(false);
    expect(memoryRecallSchema.safeParse({ query: "prefs", top_k: 0 }).success).toBe(false);
    expect(memoryRecallSchema.safeParse({ query: "" }).success).toBe(false);
    expect(memoryRecallSchema.safeParse({ query: "q".repeat(2001) }).success).toBe(false);
    expect(memoryRecallSchema.safeParse({ query: "q", scopes: ["bogus"] }).success).toBe(false);
  });

  it("item responses are snake_case public rows without numeric internals", () => {
    expect(memoryItemResponseSchema.safeParse(item).success).toBe(true);
    expect("org_id" in memoryItemResponseSchema.shape).toBe(false);
    expect(memoryItemResponseSchema.safeParse({ ...item, org_id: 7 }).success).toBe(false);
    expect(memoryItemResponseSchema.safeParse({ ...item, status: "deleted" }).success).toBe(false);
    expect(memoryItemResponseSchema.safeParse({ ...item, sensitivity: "private" }).success).toBe(false);
  });

  it("correct requires at least one editable field and shares bounds", () => {
    expect(memoryCorrectSchema.safeParse({}).success).toBe(false);
    expect(memoryCorrectSchema.safeParse({ content: "fixed" }).success).toBe(true);
    expect(memoryCorrectSchema.safeParse({ importance: 0.8, confidence: 0.9 }).success).toBe(true);
    expect(memoryCorrectSchema.safeParse({ importance: 2 }).success).toBe(false);
    expect(memoryCorrectSchema.safeParse({ sensitivity: "restricted" }).success).toBe(true);
  });

  it("recall and export responses wrap strict item rows", () => {
    expect(
      memoryRecallResponseSchema.safeParse({ items: [{ item, score: 0.9 }], vector_used: true, degraded: [] }).success,
    ).toBe(true);
    expect(
      memoryRecallResponseSchema.safeParse({
        items: [{ item, score: 0.9 }],
        vector_used: false,
        degraded: ["vector_unavailable"],
      }).success,
    ).toBe(true);
    expect(memoryRecallResponseSchema.safeParse({ items: [{ item, score: 0.9 }], vector_used: false }).success).toBe(
      false,
    );
    expect(memoryRecallResponseSchema.safeParse({ items: [], vector_used: false, degraded: "x" }).success).toBe(false);
    expect(memoryExportResponseSchema.safeParse({ exported_at: item.created_at, items: [item] }).success).toBe(true);
    expect(memoryExportResponseSchema.safeParse({ exported_at: item.created_at, items: [{ ...item, id: 5 }] }).success).toBe(
      false,
    );
  });
});
