import { AppError } from "@corekg/framework";
import type {
  LexiconImportPreviewItem,
  LexiconImportPreviewResponse,
} from "@corekg/contracts";
import { parseSynonymExtraction } from "../domain/lexicon-import.js";
import type { LexiconService } from "./lexicon-service.js";

export const LEXICON_IMPORT_MAX_FILE_BYTES = 1024 * 1024;
export const LEXICON_IMPORT_MAX_TEXT_CHARS = 20_000;

const SYSTEM_PROMPT =
  "你是同义词抽取助手。请从用户提供的文本中抽取同义词组。" +
  "只输出 JSON 数组，不要输出解释或 Markdown 代码块。" +
  '数组元素格式为 {"word":"主词","child_words":["子词1","子词2"]}。' +
  "主词 1-64 字，子词最多 10 个，去掉空值、与主词相同或重复的子词。" +
  "没有可抽取内容时输出 []。";

export interface LexiconExtractionGateway {
  chat(input: {
    orgId: number;
    scene: "extraction";
    messages: Array<{ role: "system" | "user"; content: string }>;
    temperature?: number;
    maxTokens?: number;
  }): Promise<{ content: string }>;
}

export class LexiconImportService {
  constructor(
    private readonly deps: {
      lexicon: LexiconService;
      gateway: LexiconExtractionGateway;
    },
  ) {}

  async preview(input: {
    orgId: number;
    namespaceId: number;
    text: string;
  }): Promise<LexiconImportPreviewResponse> {
    const result = await this.deps.gateway.chat({
      orgId: input.orgId,
      scene: "extraction",
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: input.text },
      ],
      temperature: 0,
      maxTokens: 4000,
    });
    const drafts = parseSynonymExtraction(result.content);
    if (drafts.length === 0) {
      throw new AppError("invalid_argument", 400, "lexicon_import_empty");
    }
    const active = await this.deps.lexicon.activeWords(
      input.orgId,
      input.namespaceId,
      "synonym",
    );
    const seen = new Set<string>();
    const items: LexiconImportPreviewItem[] = drafts.map((draft) => {
      const childWords = draft.childWords.filter((child) => child.trim() !== "");
      try {
        const normalized = this.deps.lexicon.normalizeDraft({
          word: draft.word,
          childWords,
        });
        const keys = [normalized.word, ...normalized.children].map((word) =>
          word.toLowerCase(),
        );
        const duplicate = keys.some((key) => active.has(key) || seen.has(key));
        if (!duplicate) {
          for (const key of keys) {
            seen.add(key);
          }
        }
        return {
          word: normalized.word,
          child_words: normalized.children,
          status: duplicate ? "duplicate" : "ready",
        };
      } catch (error) {
        if (error instanceof AppError) {
          return {
            word: draft.word,
            child_words: childWords,
            status: "invalid",
            reason: error.message,
          };
        }
        throw error;
      }
    });
    return { items, total: items.length };
  }
}
