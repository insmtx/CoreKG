import { AppError, redactAuditValue } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuditLog, AuditLogCursor } from "../domain/audit-log.js";
import type { AuditLogRepository } from "./ports.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

export interface ListAuditLogsInput {
  orgId: Id;
  resourceType?: string;
  resourceId?: Id;
  actorId?: Id;
  action?: string;
  namespaceId?: Id;
  from?: Date;
  to?: Date;
  cursor?: string;
  limit?: number;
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
}
