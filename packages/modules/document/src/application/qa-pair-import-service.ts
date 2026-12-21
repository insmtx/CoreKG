import {
  AppError,
  IMPORT_MAX_ITEMS,
  parseImportArray,
  type ImportModelGateway,
} from "@corekg/framework";
import type {
  QaPairSmartImportPreviewItem,
  QaPairSmartImportPreviewResponse,
} from "@corekg/contracts";
import { normalizeAnswer, normalizeQuestion } from "../domain/qa-pair.js";
import type { QaPairService } from "./qa-pair-service.js";

const QA_SYSTEM_PROMPT =
  "你是问答对抽取助手。请从用户提供的文本中抽取问答对。" +
  "只输出 JSON 数组，不要输出解释或 Markdown 代码块。" +
  '数组元素格式为 [{"question":"问题","answer":"答案"}]。' +
  "不要抽取子问题，每个元素只包含 question 和 answer 两个字段。" +
  "没有可抽取内容时输出 []。";

interface ParsedQaDraft {
  question: string;
  answer: string;
}

function invalid(): never {
  throw new AppError("invalid_argument", 400, "qa_import_extract_invalid");
}

export function parseQaExtraction(content: string): ParsedQaDraft[] {
  return parseImportArray(content, {
    maxItems: IMPORT_MAX_ITEMS,
    errorCode: "qa_import_extract_invalid",
  }).map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      invalid();
    }
    const record = item as Record<string, unknown>;
    if (typeof record.question !== "string" || typeof record.answer !== "string") {
      invalid();
    }
    return { question: record.question, answer: record.answer };
  });
}

export class QaPairImportService {
  constructor(
    private readonly deps: {
      qa: Pick<QaPairService, "mainQuestions">;
      gateway: ImportModelGateway;
    },
  ) {}

  async preview(input: {
    orgId: number;
    namespaceId: number;
    text: string;
  }): Promise<QaPairSmartImportPreviewResponse> {
    const result = await this.deps.gateway.chat({
      orgId: input.orgId,
      scene: "qa",
      messages: [
        { role: "system", content: QA_SYSTEM_PROMPT },
        { role: "user", content: input.text },
      ],
      temperature: 0,
      maxTokens: 4000,
    });
    const drafts = parseQaExtraction(result.content);
    if (drafts.length === 0) {
      throw new AppError("invalid_argument", 400, "qa_import_empty");
    }
    const existing = await this.deps.qa.mainQuestions(input.orgId, input.namespaceId);
    const seen = new Set(existing.map((question) => question.replace(/\s+/g, "").toLowerCase()));
    const items: QaPairSmartImportPreviewItem[] = drafts.map((draft) => {
      try {
        const question = normalizeQuestion(draft.question);
        const answer = normalizeAnswer(draft.answer);
        const key = question.replace(/\s+/g, "").toLowerCase();
        const duplicate = seen.has(key);
        if (!duplicate) {
          seen.add(key);
        }
        return { question, answer, status: duplicate ? "duplicate" : "ready" };
      } catch (error) {
        if (error instanceof AppError) {
          return {
            question: draft.question,
            answer: draft.answer,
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
