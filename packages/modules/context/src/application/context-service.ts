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
  namespaceIds: number[];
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

export interface ContextPackageItem {
  type: "passage";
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
    if (input.namespaceIds.length === 0) {
      throw new AppError("invalid_argument", 400, "namespace_ids_required");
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
    const query = [...input.task.subjects.map((subject) => subject.name), ...template.keywords]
      .join(" ")
      .trim();

    const result = await this.deps.retrieval.query({
      orgId: input.orgId,
      namespaceIds: input.namespaceIds,
      query,
      mode: "fast",
      topK: input.topK ?? CONTEXT_TOP_K,
      includeEvidence: true,
      aclSubject: input.subject,
    });

    const now = this.now();
    const seen = new Set<string>();
    const scored: ContextPackageItem[] = [];
    for (const item of result.items) {
      if (seen.has(item.passagePublicId)) {
        continue;
      }
      seen.add(item.passagePublicId);
      scored.push({
        type: "passage",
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
    scored.sort((a, b) => b.score - a.score || a.passagePublicId.localeCompare(b.passagePublicId));

    const tokens = new Map<string, number>();
    result.items.forEach((item) => {
      tokens.set(item.passagePublicId, item.tokenCount ?? 0);
    });

    const items: ContextPackageItem[] = [];
    let totalTokens = 0;
    let droppedItems = 0;
    for (const item of scored) {
      const cost = tokens.get(item.passagePublicId) ?? 0;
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
