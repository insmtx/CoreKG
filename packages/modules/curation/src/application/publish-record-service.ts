import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { GraphObjectSnapshot, PublishRecordDiffEntry } from "@corekg/contracts";
import type {
  CurationRepository,
  GraphDirectory,
  PublishRecord,
  PublishRecordFilters,
} from "./ports.js";

/**
 * Publish-record reads (Task 2.5): graph-scoped list with filters and
 * org-scoped detail. Authorization happens in the routes; reads never gate.
 */
export class PublishRecordService {
  constructor(
    private readonly repository: CurationRepository,
    private readonly directory: GraphDirectory,
  ) {}

  async list(
    orgId: Id,
    graphPublicId: string,
    filters: PublishRecordFilters,
  ): Promise<{ items: PublishRecord[]; nextCursor: string | null }> {
    const graph = await this.directory.find(orgId, graphPublicId);
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    const namespaceId = graph.namespaceId;
    if (namespaceId === undefined || namespaceId <= 0) {
      throw new AppError("internal_error", 500, "graph namespace missing");
    }
    return this.repository.listPublishRecords({
      orgId,
      namespaceId,
      ...(filters.targetType === undefined ? {} : { targetType: filters.targetType }),
      ...(filters.targetPublicId === undefined ? {} : { targetPublicId: filters.targetPublicId }),
      ...(filters.action === undefined ? {} : { action: filters.action }),
      ...(filters.cursor === undefined ? {} : { cursor: filters.cursor }),
      limit: filters.limit,
    });
  }

  async detail(orgId: Id, publicId: string): Promise<PublishRecord> {
    const record = await this.repository.findPublishRecord(orgId, publicId);
    if (record === undefined) {
      throw new AppError("not_found", 404, "publish record not found");
    }
    return record;
  }
}

/**
 * Pure top-level diff between two snapshots. Values compare as canonical
 * JSON (key order insensitive); a changed nested value is reported once under
 * its top-level field. Missing sides diff against null.
 */
export function publishRecordDiff(
  before: GraphObjectSnapshot | null,
  after: GraphObjectSnapshot | null,
): PublishRecordDiffEntry[] {
  if (before === null && after === null) return [];
  const beforeRecord = (before ?? {}) as Record<string, unknown>;
  const afterRecord = (after ?? {}) as Record<string, unknown>;
  const fields = [
    ...Object.keys(afterRecord),
    ...Object.keys(beforeRecord).filter((key) => !(key in afterRecord)),
  ];
  const entries: PublishRecordDiffEntry[] = [];
  for (const field of fields) {
    const beforeValue = before === null ? null : beforeRecord[field] ?? null;
    const afterValue = after === null ? null : afterRecord[field] ?? null;
    if (canonicalJson(beforeValue) !== canonicalJson(afterValue)) {
      entries.push({ field, before: beforeValue, after: afterValue });
    }
  }
  return entries;
}

/** JSON with recursively sorted object keys; arrays keep their order. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortKeys(record[key]);
    }
    return sorted;
  }
  return value;
}
