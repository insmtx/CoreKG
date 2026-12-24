import { AppError, redactAuditValue } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuditLog, AuditLogCursor } from "../domain/audit-log.js";
import type { AuditLogRepository } from "./ports.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const EXPORT_BATCH_SIZE = 500;
const DEFAULT_EXPORT_LIMIT = 10_000;
const MAX_EXPORT_LIMIT = 10_000;
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

export interface ListAuditLogsInput {
  orgId: Id;
  resourceType?: string;
  resourceId?: Id;
  actorId?: Id;
  deptId?: Id;
  action?: string;
  namespaceId?: Id;
  from?: Date;
  to?: Date;
  cursor?: string;
  limit?: number;
}

export type AuditLogExportFormat = "csv" | "jsonl";

export interface ExportAuditLogsInput {
  orgId: Id;
  resourceType?: string;
  resourceId?: Id;
  actorId?: Id;
  deptId?: Id;
  action?: string;
  namespaceId?: Id;
  from?: Date;
  to?: Date;
  format?: AuditLogExportFormat;
  limit?: number;
}

export interface AuditLogExport {
  format: AuditLogExportFormat;
  contentType: string;
  filename: string;
  body: string;
  count: number;
}

export interface AuditLogPage {
  items: AuditLog[];
  nextCursor: string | null;
}

function encodeCursor(log: AuditLog): string {
  const createdAt = log.createdAtCursor ?? log.createdAt.toISOString();
  return Buffer.from(JSON.stringify({ id: log.id, created_at: createdAt })).toString("base64url");
}

function decodeCursor(raw: string): AuditLogCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("cursor");
    }
    const record = parsed as Record<string, unknown>;
    const id = Number(record.id);
    const createdAt = record.created_at;
    if (
      !Number.isInteger(id) ||
      id <= 0 ||
      typeof createdAt !== "string" ||
      createdAt === "" ||
      Number.isNaN(new Date(createdAt).getTime())
    ) {
      throw new Error("cursor");
    }
    return { id, createdAt };
  } catch {
    throw INVALID("invalid_cursor");
  }
}

function redacted(log: AuditLog): AuditLog {
  return {
    ...log,
    before: redactAuditValue(log.before),
    after: redactAuditValue(log.after),
    decision: redactAuditValue(log.decision),
  };
}

function exportRow(log: AuditLog): Record<string, unknown> {
  const value = redacted(log);
  return {
    id: String(value.id),
    org_id: String(value.orgId),
    dept_id: value.deptId === null ? null : String(value.deptId),
    namespace_id: value.namespaceId === null ? null : String(value.namespaceId),
    actor_id: value.actorId === null ? null : String(value.actorId),
    action: value.action,
    resource_type: value.resourceType,
    resource_id: value.resourceId === null ? null : String(value.resourceId),
    before: value.before,
    after: value.after,
    decision: value.decision,
    trace_id: value.traceId,
    created_at: value.createdAt.toISOString(),
  };
}

const CSV_COLUMNS = [
  "id",
  "created_at",
  "org_id",
  "dept_id",
  "namespace_id",
  "actor_id",
  "action",
  "resource_type",
  "resource_id",
  "trace_id",
  "before",
  "after",
  "decision",
] as const;

function csvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  let text = typeof value === "string" ? value : JSON.stringify(value);
  // Guard spreadsheet formula injection while keeping the value readable.
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function exportBody(format: AuditLogExportFormat, rows: Record<string, unknown>[]): string {
  if (format === "jsonl") {
    return rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
  }
  const lines = [CSV_COLUMNS.join(",")];
  for (const row of rows) {
    lines.push(CSV_COLUMNS.map((column) => csvCell(row[column])).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

function exportFilename(format: AuditLogExportFormat, now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `audit-logs-${stamp}.${format}`;
}

export class AuditService {
  constructor(private readonly repository: AuditLogRepository) {}

  async list(input: ListAuditLogsInput): Promise<AuditLogPage> {
    const limit = input.limit ?? DEFAULT_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw INVALID("limit_must_be_1_to_200");
    }
    if (input.from !== undefined && input.to !== undefined && input.from > input.to) {
      throw INVALID("invalid_time_range");
    }
    const items = await this.repository.list({
      orgId: input.orgId,
      limit,
      ...(input.resourceType === undefined ? {} : { resourceType: input.resourceType }),
      ...(input.resourceId === undefined ? {} : { resourceId: input.resourceId }),
      ...(input.actorId === undefined ? {} : { actorId: input.actorId }),
      ...(input.deptId === undefined ? {} : { deptId: input.deptId }),
      ...(input.action === undefined ? {} : { action: input.action }),
      ...(input.namespaceId === undefined ? {} : { namespaceId: input.namespaceId }),
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.to === undefined ? {} : { to: input.to }),
      ...(input.cursor === undefined ? {} : { cursor: decodeCursor(input.cursor) }),
    });
    const last = items[items.length - 1];
    return {
      items: items.map(redacted),
      nextCursor: items.length === limit && last !== undefined ? encodeCursor(last) : null,
    };
  }

  async get(orgId: Id, id: Id): Promise<AuditLog> {
    if (!Number.isInteger(id) || id <= 0) {
      throw INVALID("invalid_audit_log_id");
    }
    const log = await this.repository.findById(orgId, id);
    if (log === undefined) {
      throw new AppError("not_found", 404, "audit_log_not_found");
    }
    return redacted(log);
  }

  /**
   * Exports filtered audit rows (redacted) as JSONL or CSV. Reads newest-first
   * in keyset batches; `limit` is the maximum number of exported rows.
   */
  async export(input: ExportAuditLogsInput): Promise<AuditLogExport> {
    const format = input.format ?? "jsonl";
    if (format !== "csv" && format !== "jsonl") {
      throw INVALID("invalid_export_format");
    }
    const limit = input.limit ?? DEFAULT_EXPORT_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_EXPORT_LIMIT) {
      throw INVALID("limit_must_be_1_to_10000");
    }
    if (input.from !== undefined && input.to !== undefined && input.from > input.to) {
      throw INVALID("invalid_time_range");
    }
    const rows: Record<string, unknown>[] = [];
    let cursor: AuditLogCursor | undefined;
    while (rows.length < limit) {
      const batchLimit = Math.min(EXPORT_BATCH_SIZE, limit - rows.length);
      const batch = await this.repository.list({
        orgId: input.orgId,
        limit: batchLimit,
        ...(input.resourceType === undefined ? {} : { resourceType: input.resourceType }),
        ...(input.resourceId === undefined ? {} : { resourceId: input.resourceId }),
        ...(input.actorId === undefined ? {} : { actorId: input.actorId }),
        ...(input.deptId === undefined ? {} : { deptId: input.deptId }),
        ...(input.action === undefined ? {} : { action: input.action }),
        ...(input.namespaceId === undefined ? {} : { namespaceId: input.namespaceId }),
        ...(input.from === undefined ? {} : { from: input.from }),
        ...(input.to === undefined ? {} : { to: input.to }),
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const log of batch) {
        rows.push(exportRow(log));
      }
      const last = batch[batch.length - 1];
      if (batch.length < batchLimit || last === undefined) {
        break;
      }
      cursor = {
        id: last.id,
        createdAt: last.createdAtCursor ?? last.createdAt.toISOString(),
      };
    }
    return {
      format,
      contentType:
        format === "csv"
          ? "text/csv; charset=utf-8"
          : "application/x-ndjson; charset=utf-8",
      filename: exportFilename(format, new Date()),
      body: exportBody(format, rows),
      count: rows.length,
    };
  }
}
