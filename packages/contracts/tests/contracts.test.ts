import { describe, expect, it } from "vitest";
import {
  ERROR_STATUS,
  graphImportBulkSchema,
  graphImportItemSchema,
  graphImportPreviewSchema,
  lexiconTermBulkCreateSchema,
  lexiconTermImportPreviewSchema,
  statusOf,
  tagBulkCreateSchema,
  tagImportPreviewSchema,
} from "../src/index.js";
import type { ApiError, CursorPage } from "../src/index.js";

describe("error contract", () => {
  it("maps public error codes to http status", () => {
    expect(ERROR_STATUS.invalid_argument).toBe(400);
    expect(ERROR_STATUS.unauthenticated).toBe(401);
    expect(ERROR_STATUS.permission_denied).toBe(403);
    expect(ERROR_STATUS.not_found).toBe(404);
    expect(ERROR_STATUS.rate_limited).toBe(429);
    expect(ERROR_STATUS.not_implemented).toBe(501);
    expect(statusOf("degraded")).toBe(200);
  });

  it("keeps the wire shape explicit", () => {
    const body: ApiError = { code: "not_found", message: "missing", trace_id: "t" };
    expect(Object.keys(body).sort()).toEqual(["code", "message", "trace_id"]);
  });
});

describe("pagination contract", () => {
  it("uses a cursor rather than offsets", () => {
    const page: CursorPage<number> = { items: [1, 2], nextCursor: "abc" };
    expect(page.nextCursor).toBe("abc");
  });
});

describe("tag smart import contract", () => {
  it("accepts valid tag batches and trims preview text", () => {
    expect(
      tagBulkCreateSchema.parse({
        namespace_id: "ns1",
        items: [
          { group: "技术", name: "检索" },
          { group: "技术", name: "RAG" },
        ],
      }).items,
    ).toEqual([
      { group: "技术", name: "检索" },
      { group: "技术", name: "RAG" },
    ]);
    expect(
      tagImportPreviewSchema.parse({ namespace_id: "ns1", text: " 技术 检索 " }).text,
    ).toBe("技术 检索");
  });

  it("rejects invalid preview text and bulk tag items", () => {
    expect(
      tagImportPreviewSchema.safeParse({ namespace_id: "ns1", text: "   " }).success,
    ).toBe(false);
    expect(
      tagImportPreviewSchema.safeParse({
        namespace_id: "ns1",
        text: "a".repeat(20_001),
      }).success,
    ).toBe(false);
    expect(
      tagBulkCreateSchema.safeParse({
        namespace_id: "ns1",
        items: [{ group: "", name: "标签" }],
      }).success,
    ).toBe(false);
    expect(
      tagBulkCreateSchema.safeParse({
        namespace_id: "ns1",
        items: [{ group: "技术", name: "a".repeat(65) }],
      }).success,
    ).toBe(false);
  });

  it("rejects empty batches and batches over 200 items", () => {
    expect(
      tagBulkCreateSchema.safeParse({ namespace_id: "ns1", items: [] }).success,
    ).toBe(false);
    const items = Array.from({ length: 201 }, (_, index) => ({
      group: "技术",
      name: `t${index}`,
    }));
    expect(
      tagBulkCreateSchema.safeParse({ namespace_id: "ns1", items }).success,
    ).toBe(false);
  });
});

describe("graph smart import contract", () => {
  const item = {
    subject: "Alice",
    subject_class: "Person",
    relation: "works_at",
    object: "Acme",
    object_class: "Organization",
  };

  it("validates preview text and a single triple item", () => {
    expect(graphImportPreviewSchema.parse({ text: " Alice works_at Acme " }).text).toBe(
      "Alice works_at Acme",
    );
    expect(graphImportItemSchema.parse(item)).toEqual(item);
    expect(
      graphImportBulkSchema.parse({ items: [item, { ...item, object: "Beta" }] }).items,
    ).toHaveLength(2);
  });

  it("rejects blank preview text and overlong fields", () => {
    expect(graphImportPreviewSchema.safeParse({ text: "  " }).success).toBe(false);
    expect(
      graphImportPreviewSchema.safeParse({ text: "a".repeat(20_001) }).success,
    ).toBe(false);
    for (const [field, max] of [
      ["subject", 200],
      ["object", 200],
      ["subject_class", 64],
      ["relation", 64],
      ["object_class", 64],
    ] as const) {
      expect(
        graphImportItemSchema.safeParse({ ...item, [field]: "a".repeat(max + 1) }).success,
      ).toBe(false);
      expect(graphImportItemSchema.safeParse({ ...item, [field]: "" }).success).toBe(false);
    }
  });

  it("rejects empty batches and batches over 200 items", () => {
    expect(graphImportBulkSchema.safeParse({ items: [] }).success).toBe(false);
    const items = Array.from({ length: 201 }, (_, index) => ({
      ...item,
      object: `obj${index}`,
    }));
    expect(graphImportBulkSchema.safeParse({ items }).success).toBe(false);
  });
});

describe("lexicon term import contract", () => {
  it("accepts valid term batches and trims descriptions", () => {
    const parsed = lexiconTermBulkCreateSchema.parse({
      namespace_id: "ns1",
      items: [
        { word: "RAG", description: " 检索增强生成 " },
        { word: "LLM", description: "大语言模型" },
      ],
    });
    expect(parsed.items).toEqual([
      { word: "RAG", description: "检索增强生成" },
      { word: "LLM", description: "大语言模型" },
    ]);
  });

  it("rejects term batches with missing or blank descriptions", () => {
    expect(
      lexiconTermBulkCreateSchema.safeParse({
        namespace_id: "ns1",
        items: [{ word: "RAG" }],
      }).success,
    ).toBe(false);
    expect(
      lexiconTermBulkCreateSchema.safeParse({
        namespace_id: "ns1",
        items: [{ word: "RAG", description: "   " }],
      }).success,
    ).toBe(false);
  });

  it("rejects descriptions over 255 characters", () => {
    expect(
      lexiconTermBulkCreateSchema.safeParse({
        namespace_id: "ns1",
        items: [{ word: "RAG", description: "a".repeat(256) }],
      }).success,
    ).toBe(false);
  });

  it("rejects empty batches and batches over 200 items", () => {
    expect(
      lexiconTermBulkCreateSchema.safeParse({ namespace_id: "ns1", items: [] }).success,
    ).toBe(false);
    const items = Array.from({ length: 201 }, (_, index) => ({
      word: `w${index}`,
      description: `描述${index}`,
    }));
    expect(
      lexiconTermBulkCreateSchema.safeParse({ namespace_id: "ns1", items }).success,
    ).toBe(false);
  });

  it("validates term preview text", () => {
    expect(
      lexiconTermImportPreviewSchema.safeParse({ namespace_id: "ns1", text: " 术语 " }).data,
    ).toEqual({ namespace_id: "ns1", text: "术语" });
    expect(
      lexiconTermImportPreviewSchema.safeParse({ namespace_id: "ns1", text: "   " }).success,
    ).toBe(false);
    expect(
      lexiconTermImportPreviewSchema.safeParse({
        namespace_id: "ns1",
        text: "a".repeat(20_001),
      }).success,
    ).toBe(false);
  });
});
