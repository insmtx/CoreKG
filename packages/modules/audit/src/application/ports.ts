import type { Id } from "@corekg/shared";
import type { AuditLog, AuditLogQuery } from "../domain/audit-log.js";

export interface AuditLogRepository {
  list(query: AuditLogQuery): Promise<AuditLog[]>;
  findById(orgId: Id, id: Id): Promise<AuditLog | undefined>;
}
