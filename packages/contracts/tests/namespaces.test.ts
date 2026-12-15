import { describe, expect, it } from "vitest";
import {
  chatCompletionSchema,
  chatSessionCreateSchema,
  contextResolveSchema,
  eventEnvelopeSchema,
  internalRetrievalQuerySchema,
  namespaceCreateSchema,
  namespaceListResponseSchema,
  namespaceResponseSchema,
  retrievalQuerySchema,
} from "../src/index.js";

describe("namespace contracts", () => {
  it("validates namespace create requests", () => {
    expect(namespaceCreateSchema.parse({ name: "Finance", description: "docs" })).toEqual({
      name: "Finance",
      description: "docs",
    });
    expect(namespaceCreateSchema.safeParse({ name: "" }).success).toBe(false);
    expect(namespaceCreateSchema.safeParse({ name: "x", description: "a".repeat(2001) }).success).toBe(false);
  });

  it("validates namespace list responses", () => {
    const item = {
      id: "ns1",
      name: "Finance",
      description: "",
      status: "active",
      created_at: "2026-12-15T00:00:00.000Z",
      is_admin: true,
    };
    expect(namespaceResponseSchema.parse(item)).toEqual(item);
    expect(namespaceListResponseSchema.parse({ items: [item], nextCursor: null })).toEqual({
      items: [item],
      nextCursor: null,
    });
  });

  it("accepts namespace_ids in retrieval queries and rejects an empty list", () => {
    expect(
      retrievalQuerySchema.parse({ namespace_ids: ["ns1"], query: "revenue" }),
    ).toMatchObject({ namespace_ids: ["ns1"], query: "revenue" });
    expect(
      retrievalQuerySchema.safeParse({ namespace_ids: [], query: "revenue" }).success,
    ).toBe(false);
    expect(
      internalRetrievalQuerySchema.parse({
        org_id: 1,
        namespace_ids: [2],
        subject_type: "user",
        subject_id: 3,
        query: "revenue",
      }),
    ).toMatchObject({ namespace_ids: [2], query: "revenue" });
  });

  it("accepts namespace_ids in context and chat requests with legacy aliases", () => {
    const task = { type: "qa" as const };
    expect(contextResolveSchema.parse({ namespace_ids: ["ns1"], task })).toMatchObject({
      namespace_ids: ["ns1"],
    });
    expect(contextResolveSchema.parse({ space_public_ids: ["ns1"], task })).toMatchObject({
      space_public_ids: ["ns1"],
    });
    expect(contextResolveSchema.safeParse({ task }).success).toBe(false);
    expect(chatSessionCreateSchema.parse({ namespace_ids: ["ns1"] })).toMatchObject({
      namespace_ids: ["ns1"],
    });
    expect(chatSessionCreateSchema.parse({ space_public_ids: ["ns1"] })).toMatchObject({
      space_public_ids: ["ns1"],
    });
    expect(chatSessionCreateSchema.safeParse({}).success).toBe(false);
    expect(
      chatCompletionSchema.parse({
        messages: [{ role: "user", content: "hi" }],
        namespace_ids: ["ns1"],
      }),
    ).toMatchObject({ namespace_ids: ["ns1"] });
  });

  it("requires namespace_id or legacy space_id on event envelopes", () => {
    const base = {
      event_id: "e1",
      event_type: "document.uploaded",
      event_version: 1,
      aggregate_type: "document",
      aggregate_id: "1",
      aggregate_version: 1,
      org_id: "1",
      occurred_at: "2026-12-15T00:00:00.000Z",
      trace_id: "t1",
      payload: {},
    };
    expect(eventEnvelopeSchema.parse({ ...base, namespace_id: "2" })).toMatchObject({
      namespace_id: "2",
    });
    expect(eventEnvelopeSchema.parse({ ...base, namespace_id: "2", space_id: "2" })).toMatchObject({
      namespace_id: "2",
      space_id: "2",
    });
    expect(eventEnvelopeSchema.safeParse(base).success).toBe(false);
  });
});
