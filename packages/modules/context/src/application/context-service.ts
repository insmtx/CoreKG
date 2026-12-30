import { AppError } from "@corekg/framework";
import {
  templateOf,
  type ContextSubject,
  type ContextTaskType,
} from "../domain/templates.js";
import type { ContextRetrievalPort } from "./ports.js";

export const DEFAULT_MAX_TOKENS = 8_000;
export const MAX_MAX_TOKENS = 32_000;
const CONTEXT_TOP_K = 50;

export interface ContextResolveInput {
  orgId: number;
  namespaceId: number;
  subject: { type: "user" | "api_key"; id: number };
  task: {
    type: ContextTaskType;
    subjects: ContextSubject[];
    requirements?: "passage"[] | undefined;
  };
  maxTokens?: number | undefined;
  /** Retrieval depth before scoring; agent mode asks for 10. */
  topK?: number | undefined;
}

export interface PassageContextPackageItem {
  kind: "passage";
  passagePublicId: string;
  namespaceId: number;
  documentPublicId: string;
  documentVersionPublicId: string;
  content: string;
  contentType?: string;
  headingPath?: string[];
  score: number;
  evidence: Array<{ publicId: string; type: string; page: number | null; blockId: string }>;
}

export interface QaContextPackageItem {
  kind: "qa";
  qaPublicId: string;
  namespaceId: number;
  question: string;
  content: string;
  sourceDocumentPublicId?: string | undefined;
  sourceSheetPublicId?: string | undefined;
  sourceRow?: number | undefined;
  score: number;
}

export type ContextPackageItem = PassageContextPackageItem | QaContextPackageItem;

function itemKey(item: ContextPackageItem | ContextRetrievalPortItem): string {
  return item.kind === "qa"
    ? `qa:${item.qaPublicId}`
    : `passage:${item.passagePublicId}`;
}

type ContextRetrievalPortItem = Awaited<
  ReturnType<ContextRetrievalPort["query"]>
>["items"][number];

export interface ContextPackage {
  items: ContextPackageItem[];
  totalTokens: number;
  droppedItems: number;
  degraded: string[];
}

export class ContextService {
  private readonly now: () => Date;

  constructor(
    private readonly deps: { retrieval: ContextRetrievalPort; now?: () => Date },
  ) {
    this.now = deps.now ?? (() => new Date());
  }

  async resolve(input: ContextResolveInput): Promise<ContextPackage> {
    if (!Number.isInteger(input.namespaceId) || input.namespaceId <= 0) {
      throw new AppError("invalid_argument", 400, "namespace_id_required");
    }
    if (input.task.requirements !== undefined && input.task.requirements.length > 0) {
      // v1 only supports passages; any other requirement is rejected earlier.
      if (input.task.requirements.some((item) => item !== "passage")) {
        throw new AppError("invalid_argument", 400, "context_requirement_unsupported");
      }
    }
    const maxTokens = Math.min(input.maxTokens ?? DEFAULT_MAX_TOKENS, MAX_MAX_TOKENS);
    const template = templateOf(input.task.type);
    if (template === undefined) {
      throw new AppError("invalid_argument", 400, "context_task_type_unsupported");
    }
    const subjectQuery = input.task.subjects.map((subject) => subject.name).join(" ").trim();
    const query = [subjectQuery, ...template.keywords].join(" ").trim();

    const result = await this.deps.retrieval.query({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      query,
      mode: "fast",
      topK: input.topK ?? CONTEXT_TOP_K,
      includeEvidence: true,
      aclSubject: input.subject,
      ...(subjectQuery === "" ? {} : { scopeQuery: subjectQuery }),
    });

    const now = this.now();
    const seen = new Set<string>();
    const scored: ContextPackageItem[] = [];
    for (const item of result.items) {
      const key = itemKey(item);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      if (item.kind === "qa") {
        scored.push({
          kind: "qa",
          qaPublicId: item.qaPublicId,
          namespaceId: item.namespaceId,
          question: item.question,
          content: item.content,
          ...(item.sourceDocumentPublicId === undefined
            ? {}
            : { sourceDocumentPublicId: item.sourceDocumentPublicId }),
          ...(item.sourceSheetPublicId === undefined
            ? {}
            : { sourceSheetPublicId: item.sourceSheetPublicId }),
          ...(item.sourceRow === undefined ? {} : { sourceRow: item.sourceRow }),
          score: template.score(item, input.task.subjects, now),
        });
        continue;
      }
      scored.push({
        kind: "passage",
        passagePublicId: item.passagePublicId,
        namespaceId: item.namespaceId,
        documentPublicId: item.documentPublicId,
        documentVersionPublicId: item.documentVersionPublicId,
        content: item.content,
        ...(item.contentType === undefined ? {} : { contentType: item.contentType }),
        ...(item.headingPath === undefined ? {} : { headingPath: item.headingPath }),
        score: template.score(item, input.task.subjects, now),
        evidence: item.evidence.map((evidence) => ({
          publicId: evidence.publicId,
          type: evidence.type,
          page: evidence.page,
          blockId: evidence.blockId,
        })),
      });
    }
    scored.sort((a, b) => b.score - a.score || itemKey(a).localeCompare(itemKey(b)));

    const tokens = new Map<string, number>();
    result.items.forEach((item) => {
      tokens.set(itemKey(item), item.tokenCount ?? 0);
    });

    const items: ContextPackageItem[] = [];
    let totalTokens = 0;
    let droppedItems = 0;
    for (const item of scored) {
      const cost = tokens.get(itemKey(item)) ?? 0;
      if (totalTokens + cost > maxTokens) {
        droppedItems += 1;
        continue;
      }
      totalTokens += cost;
      items.push(item);
    }

    return {
      items,
      totalTokens,
      droppedItems,
      degraded: [...result.degraded],
    };
  }
}
