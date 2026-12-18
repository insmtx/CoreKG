import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import {
  LexiconImportService,
  type LexiconExtractionGateway,
} from "../src/application/lexicon-import-service.js";
import { LexiconService } from "../src/application/lexicon-service.js";
import {
  parseSynonymExtraction,
  parseTermExtraction,
} from "../src/domain/lexicon-import.js";
import type { LexiconEntry } from "../src/domain/lexicon.js";
import type { LexiconRepository } from "../src/application/ports.js";

const errorOf = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("parseSynonymExtraction", () => {
  it("parses JSON from a ```json code block", () => {
    expect(
      parseSynonymExtraction('```json\n[{"word":"税","child_words":["tax"]}]\n```'),
    ).toEqual([{ word: "税", childWords: ["tax"] }]);
  });

  it("parses the first fenced block surrounded by prose", () => {
    expect(
      parseSynonymExtraction(
        '结果如下：\n```json\n[{"word":"税","child_words":["tax"]}]\n```\n以上。',
      ),
    ).toEqual([{ word: "税", childWords: ["tax"] }]);
    expect(
      errorOf(() =>
        parseSynonymExtraction('说明\n```json\n{"word":"税"}\n```\n结束'),
      ),
    ).toMatchObject({ message: "lexicon_import_extract_invalid" });
  });

  it("treats empty or missing child_words as an empty list", () => {
    expect(
      parseSynonymExtraction('[{"word":"税","child_words":[]},{"word":"费"}]'),
    ).toEqual([
      { word: "税", childWords: [] },
      { word: "费", childWords: [] },
    ]);
  });

  it("rejects invalid JSON", () => {
    expect(errorOf(() => parseSynonymExtraction("not json"))).toBeInstanceOf(AppError);
    expect(errorOf(() => parseSynonymExtraction("not json"))).toMatchObject({
      code: "invalid_argument",
      status: 400,
      message: "lexicon_import_extract_invalid",
    });
  });

  it("rejects non-array output", () => {
    expect(errorOf(() => parseSynonymExtraction('{"word":"税"}'))).toMatchObject({
      status: 400,
      message: "lexicon_import_extract_invalid",
    });
  });

  it("rejects malformed items", () => {
    expect(errorOf(() => parseSynonymExtraction("[1]"))).toMatchObject({
      message: "lexicon_import_extract_invalid",
    });
    expect(errorOf(() => parseSynonymExtraction('[{"word":1}]'))).toMatchObject({
      message: "lexicon_import_extract_invalid",
    });
    expect(
      errorOf(() => parseSynonymExtraction('[{"word":"税","child_words":[1]}]')),
    ).toMatchObject({ message: "lexicon_import_extract_invalid" });
  });

  it("rejects more than 200 items", () => {
    const items = Array.from({ length: 201 }, (_, index) => ({ word: `w${index}` }));
    expect(errorOf(() => parseSynonymExtraction(JSON.stringify(items)))).toMatchObject({
      status: 400,
      message: "lexicon_import_extract_invalid",
    });
  });
});

describe("parseTermExtraction", () => {
  it("parses JSON from a code fence", () => {
    expect(
      parseTermExtraction(
        '```json\n[{"word":"RAG","description":"检索增强生成"}]\n```',
      ),
    ).toEqual([{ word: "RAG", description: "检索增强生成" }]);
  });

  it("rejects invalid JSON", () => {
    expect(errorOf(() => parseTermExtraction("not json"))).toMatchObject({
      code: "invalid_argument",
      status: 400,
      message: "lexicon_import_extract_invalid",
    });
  });

  it("rejects non-array output", () => {
    expect(
      errorOf(() => parseTermExtraction('{"word":"RAG","description":"检索"}')),
    ).toMatchObject({ message: "lexicon_import_extract_invalid" });
  });

  it("rejects malformed items and non-string fields", () => {
    expect(errorOf(() => parseTermExtraction("[1]"))).toMatchObject({
      message: "lexicon_import_extract_invalid",
    });
    expect(
      errorOf(() => parseTermExtraction('[{"word":1,"description":"说明"}]')),
    ).toMatchObject({ message: "lexicon_import_extract_invalid" });
    expect(
      errorOf(() => parseTermExtraction('[{"word":"术语","description":1}]')),
    ).toMatchObject({ message: "lexicon_import_extract_invalid" });
    expect(errorOf(() => parseTermExtraction('[{"word":"术语"}]'))).toMatchObject({
      message: "lexicon_import_extract_invalid",
    });
  });

  it("rejects more than 200 items", () => {
    const items = Array.from({ length: 201 }, (_, index) => ({
      word: `w${index}`,
      description: `d${index}`,
    }));
    expect(errorOf(() => parseTermExtraction(JSON.stringify(items)))).toMatchObject({
      status: 400,
      message: "lexicon_import_extract_invalid",
    });
  });
});

describe("lexicon import service helpers", () => {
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

  it("normalizes drafts with the same rules as create", () => {
    const service = new LexiconService({} as unknown as LexiconRepository);
    expect(
      service.normalizeDraft({ word: " 税 ", childWords: ["tax", "tax", " 关税 "] }),
    ).toEqual({ word: "税", children: ["tax", "关税"] });
    expect(errorOf(() => service.normalizeDraft({ word: "  " }))).toMatchObject({
      message: "lexicon_word_invalid",
    });
    expect(
      service.normalizeDraft({ word: "税", childWords: ["tax", "Tax"] }),
    ).toEqual({ word: "税", children: ["tax"] });
    expect(
      errorOf(() => service.normalizeDraft({ word: "税", childWords: ["税"] })),
    ).toMatchObject({ message: "lexicon_child_equals_parent" });
    expect(
      errorOf(() => service.normalizeDraft({ word: "Tax", childWords: ["tax"] })),
    ).toMatchObject({ message: "lexicon_child_equals_parent" });
    expect(
      errorOf(() =>
        service.normalizeDraft({
          word: "税",
          childWords: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"],
        }),
      ),
    ).toMatchObject({ message: "lexicon_children_too_many" });
  });

  it("returns lowercase active words for one kind", async () => {
    const service = new LexiconService({
      allActive: async () => [
        entry({ id: 1, word: "RAG" }),
        entry({ id: 2, word: "Tax", parentId: 1 }),
        entry({ id: 3, kind: "major", word: "LLM" }),
      ],
    } as unknown as LexiconRepository);
    expect([...(await service.activeWords(1, 1, "synonym"))].sort()).toEqual([
      "rag",
      "tax",
    ]);
  });

  it("normalizes terms with word and description rules", () => {
    const service = new LexiconService({} as unknown as LexiconRepository);
    expect(
      service.normalizeTerm({ word: " RAG ", description: " 检索增强生成 " }),
    ).toEqual({ word: "RAG", description: "检索增强生成" });
    expect(errorOf(() => service.normalizeTerm({ word: " ", description: "说明" }))).toMatchObject({
      message: "lexicon_word_invalid",
    });
    expect(
      errorOf(() => service.normalizeTerm({ word: "RAG", description: "  " })),
    ).toMatchObject({ message: "lexicon_description_invalid" });
    expect(
      errorOf(() => service.normalizeTerm({ word: "RAG", description: "a".repeat(256) })),
    ).toMatchObject({ message: "lexicon_description_invalid" });
  });
});

describe("LexiconImportService.previewTerms", () => {
  const importService = (
    gateway: LexiconExtractionGateway,
    active: string[] = [],
  ): LexiconImportService => {
    const base = new LexiconService({} as unknown as LexiconRepository);
    return new LexiconImportService({
      lexicon: {
        normalizeTerm: (input: { word: unknown; description: unknown }) =>
          base.normalizeTerm(input),
        activeWords: async () => new Set(active),
      } as unknown as LexiconService,
      gateway,
    });
  };

  it("parses markdown JSON and marks ready, duplicate and invalid terms", async () => {
    const calls: Array<Parameters<LexiconExtractionGateway["chat"]>[0]> = [];
    const gateway: LexiconExtractionGateway = {
      chat: async (input) => {
        calls.push(input);
        return {
          content:
            "```json\n" +
            JSON.stringify([
              { word: "RAG", description: "检索增强生成" },
              { word: "LLM", description: "大语言模型" },
              { word: "rag", description: "重复术语" },
              { word: " ", description: "说明" },
              { word: "向量", description: "  " },
            ]) +
            "\n```",
        };
      },
    };
    const service = importService(gateway, ["llm"]);
    const result = await service.previewTerms({
      orgId: 7,
      namespaceId: 3,
      text: "RAG LLM",
    });
    expect(result).toEqual({
      items: [
        { word: "RAG", description: "检索增强生成", status: "ready" },
        { word: "LLM", description: "大语言模型", status: "duplicate" },
        { word: "rag", description: "重复术语", status: "duplicate" },
        {
          word: " ",
          description: "说明",
          status: "invalid",
          reason: "lexicon_word_invalid",
        },
        {
          word: "向量",
          description: "  ",
          status: "invalid",
          reason: "lexicon_description_invalid",
        },
      ],
      total: 5,
    });
    expect(calls[0]?.messages[0]?.content.startsWith("你是行业术语抽取助手")).toBe(true);
    expect(calls[0]?.messages[0]?.content).toContain(
      '[{"word":"术语","description":"说明"}]',
    );
    expect(calls[0]).toMatchObject({
      orgId: 7,
      scene: "qa",
      temperature: 0,
      maxTokens: 4000,
    });
  });

  it("rejects an empty extraction result", async () => {
    const gateway: LexiconExtractionGateway = {
      chat: async () => ({ content: "```json\n[]\n```" }),
    };
    const service = importService(gateway);
    await expect(
      service.previewTerms({ orgId: 7, namespaceId: 3, text: "nothing" }),
    ).rejects.toMatchObject({
      status: 400,
      message: "lexicon_import_empty",
    });
  });
});
