import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import { LexiconService } from "../src/application/lexicon-service.js";
import type { LexiconEntry } from "../src/domain/lexicon.js";
import type { LexiconRepository } from "../src/application/ports.js";

const entry = (overrides: Partial<LexiconEntry> & Pick<LexiconEntry, "id" | "word">): LexiconEntry => ({
  publicId: `x${overrides.id}`,
  orgId: 1,
  namespaceId: 1,
  kind: "synonym",
  description: "",
  parentId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

const serviceWith = (entries: LexiconEntry[], create?: () => Promise<never>): LexiconService =>
  new LexiconService({
    allActive: async () => entries,
    create: create ?? (async () => {
      throw new Error("unexpected");
    }),
  } as unknown as LexiconRepository);

describe("lexicon expansion", () => {
  const entries = [
    entry({ id: 1, word: "知识库" }),
    entry({ id: 2, word: "语料库", parentId: 1 }),
    entry({ id: 3, word: "文档库", parentId: 1 }),
    entry({
      id: 4,
      kind: "major",
      word: "RAG",
      description: "检索增强生成",
    }),
    entry({ id: 5, kind: "major", word: "LLM" }),
  ];

  it("replaces synonyms with their root word", async () => {
    const service = serviceWith(entries);
    expect(
      await service.expand({ orgId: 1, namespaceId: 1, query: "查一下文档库" }),
    ).toBe("查一下知识库");
  });

  it("appends industry term definitions", async () => {
    const service = serviceWith(entries);
    expect(
      await service.expand({ orgId: 1, namespaceId: 1, query: "RAG 是什么" }),
    ).toBe("RAG(检索增强生成) 是什么");
    expect(await service.expand({ orgId: 1, namespaceId: 1, query: "LLM" })).toBe("LLM");
  });

  it("prefers the longest matching word", async () => {
    const service = serviceWith([
      entry({ id: 1, word: "汽车" }),
      entry({ id: 2, word: "雷达", parentId: 1 }),
      entry({ id: 3, word: "倒车雷达", parentId: 1 }),
    ]);
    expect(
      await service.expand({ orgId: 1, namespaceId: 1, query: "倒车雷达坏了" }),
    ).toBe("汽车坏了");
  });

  it("returns the query unchanged when the org has no words", async () => {
    const service = serviceWith([]);
    expect(await service.expand({ orgId: 1, namespaceId: 1, query: "原问题" })).toBe("原问题");
  });
});

describe("lexicon validation", () => {
  it("rejects blank words before touching the repository", async () => {
    const service = serviceWith([]);
    await expect(
      service.create({ orgId: 1, namespaceId: 1, kind: "synonym", createdBy: 1, word: "   " }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("reports duplicate words as a conflict", async () => {
    const service = serviceWith([], async () => {
      throw Object.assign(new Error("duplicate"), { code: "23505" });
    });
    const error = await service
      .create({ orgId: 1, namespaceId: 1, kind: "synonym", createdBy: 1, word: "知识库" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 409 });
  });

  it("requires a description for industry terms", async () => {
    const service = serviceWith([]);
    await expect(
      service.create({ orgId: 1, namespaceId: 1, kind: "major", createdBy: 1, word: "RAG" }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
