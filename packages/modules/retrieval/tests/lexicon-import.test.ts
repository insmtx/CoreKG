import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import { LexiconService } from "../src/application/lexicon-service.js";
import { parseSynonymExtraction } from "../src/domain/lexicon-import.js";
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
});
