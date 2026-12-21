import {
  AppError,
  IMPORT_MAX_ITEMS,
  parseImportArray,
  type ImportModelGateway,
} from "@corekg/framework";
import type {
  TagImportPreviewItem,
  TagImportPreviewResponse,
} from "@corekg/contracts";
import { normalizeTagName } from "../domain/tag.js";
import type { TagService } from "./tag-service.js";

const TAG_SYSTEM_PROMPT =
  "你是标签抽取助手。请从用户提供的文本中抽取标签及所属分组。" +
  "只输出 JSON 数组，不要输出解释或 Markdown 代码块。" +
  '数组元素格式为 [{"group":"分类","name":"标签"}]。' +
  "分类和标签名各 1-64 字，去掉空值或重复项。" +
  "没有可抽取内容时输出 []。";

interface ParsedTagDraft {
  group: string;
  name: string;
}

function invalid(): never {
  throw new AppError("invalid_argument", 400, "tag_import_extract_invalid");
}

export function parseTagExtraction(content: string): ParsedTagDraft[] {
  return parseImportArray(content, {
    maxItems: IMPORT_MAX_ITEMS,
    errorCode: "tag_import_extract_invalid",
  }).map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      invalid();
    }
    const record = item as Record<string, unknown>;
    if (typeof record.group !== "string" || typeof record.name !== "string") {
      invalid();
    }
    return { group: record.group, name: record.name };
  });
}

export class TagImportService {
  constructor(
    private readonly deps: {
      tags: Pick<TagService, "activeCatalog">;
      gateway: ImportModelGateway;
    },
  ) {}

  async preview(input: {
    orgId: number;
    namespaceId: number;
    text: string;
  }): Promise<TagImportPreviewResponse> {
    const result = await this.deps.gateway.chat({
      orgId: input.orgId,
      scene: "qa",
      messages: [
        { role: "system", content: TAG_SYSTEM_PROMPT },
        { role: "user", content: input.text },
      ],
      temperature: 0,
      maxTokens: 4000,
    });
    const drafts = parseTagExtraction(result.content);
    if (drafts.length === 0) {
      throw new AppError("invalid_argument", 400, "tag_import_empty");
    }
    const catalog = await this.deps.tags.activeCatalog(
      input.orgId,
      input.namespaceId,
    );
    const groupNames = new Map(
      catalog.groups.map((group) => [group.id, group.name.toLowerCase()]),
    );
    const active = new Set<string>();
    for (const tag of catalog.tags) {
      const groupName = groupNames.get(tag.groupId);
      if (groupName !== undefined) {
        active.add(`${groupName}\0${tag.name.toLowerCase()}`);
      }
    }
    const seen = new Set<string>();
    const items: TagImportPreviewItem[] = drafts.map((draft) => {
      try {
        const group = normalizeTagName(draft.group);
        const name = normalizeTagName(draft.name);
        const key = `${group.toLowerCase()}\0${name.toLowerCase()}`;
        const duplicate = active.has(key) || seen.has(key);
        if (!duplicate) {
          seen.add(key);
        }
        return { group, name, status: duplicate ? "duplicate" : "ready" };
      } catch (error) {
        if (error instanceof AppError) {
          return {
            group: draft.group,
            name: draft.name,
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
