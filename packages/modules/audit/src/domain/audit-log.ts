import type { Id } from "@corekg/shared";

export interface AuditLog {
  id: Id;
  orgId: Id;
  deptId: Id | null;
  namespaceId: Id | null;
  actorId: Id | null;
  action: string;
  resourceType: string;
  resourceId: Id | null;
  before: unknown;
  after: unknown;
  decision: unknown;
  traceId: string | null;
  createdAt: Date;
  /** Exact database timestamp used for keyset pagination; never returned by the API. */
  createdAtCursor?: string;
}

export interface AuditLogCursor {
  id: Id;
  createdAt: string;
}

export interface AuditLogQuery {
  orgId: Id;
  resourceType?: string;
  resourceId?: Id;
  actorId?: Id;
  deptId?: Id;
  action?: string;
  namespaceId?: Id;
  from?: Date;
  to?: Date;
  cursor?: AuditLogCursor;
  limit: number;
}
