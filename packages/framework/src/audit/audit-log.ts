import type { Transaction } from "kysely";
import { sql } from "kysely";
import type { Database } from "../db/client.js";
import { getRequestContext } from "../context/request-context.js";

export interface AuditEntry {
  orgId: number;
  namespaceId?: number | null;
  /** @deprecated use namespaceId */
  spaceId?: number | null;
  actorId?: number | null;
  action: string;
  resourceType: string;
  resourceId?: number | null;
  before?: unknown;
  after?: unknown;
  decision?: unknown;
  traceId?: string;
}

/**
 * Appends one audit row inside the caller's business transaction, so a
 * destructive write and its evidence commit or roll back together.
 */
export async function writeAuditLog(
  trx: Transaction<Database>,
  entry: AuditEntry,
): Promise<void> {
  const namespaceId = entry.namespaceId ?? entry.spaceId ?? null;
  const spaceId = entry.spaceId ?? entry.namespaceId ?? null;
  await sql`
    insert into audit_logs (
      org_id, space_id, namespace_id, actor_id, action, resource_type, resource_id,
      "before", "after", decision, trace_id
    ) values (
      ${entry.orgId}, ${spaceId}, ${namespaceId}, ${entry.actorId ?? null},
      ${entry.action}, ${entry.resourceType}, ${entry.resourceId ?? null},
      ${entry.before === undefined ? null : JSON.stringify(entry.before)}::jsonb,
      ${entry.after === undefined ? null : JSON.stringify(entry.after)}::jsonb,
      ${entry.decision === undefined ? null : JSON.stringify(entry.decision)}::jsonb,
      ${entry.traceId ?? getRequestContext()?.traceId ?? null}
    )
  `.execute(trx);
}
