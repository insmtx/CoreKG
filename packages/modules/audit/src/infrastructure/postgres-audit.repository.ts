import { sql, type RawBuilder } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuditLogRepository } from "../application/ports.js";
import type { AuditLog, AuditLogQuery } from "../domain/audit-log.js";

interface AuditRow {
  id: string;
  org_id: string;
  dept_id: string | null;
  namespace_id: string | null;
  actor_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  before: unknown;
  after: unknown;
  decision: unknown;
  trace_id: string | null;
  created_at: Date | string;
  created_at_text: string;
}

const SELECT_COLUMNS = sql`
  id, org_id, dept_id, namespace_id, actor_id, action, resource_type, resource_id,
  "before", "after", decision, trace_id, created_at,
  created_at::text as created_at_text
`;

function logOf(row: AuditRow): AuditLog {
  return {
    id: Number(row.id),
    orgId: Number(row.org_id),
    deptId: row.dept_id === null ? null : Number(row.dept_id),
    namespaceId: row.namespace_id === null ? null : Number(row.namespace_id),
    actorId: row.actor_id === null ? null : Number(row.actor_id),
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id === null ? null : Number(row.resource_id),
    before: row.before,
    after: row.after,
    decision: row.decision,
    traceId: row.trace_id,
    createdAt:
      row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
    createdAtCursor: row.created_at_text,
  };
}

export function buildAuditListWhere(query: AuditLogQuery): RawBuilder<unknown> {
  const conditions: RawBuilder<unknown>[] = [sql`org_id = ${query.orgId}`];
  if (query.resourceType !== undefined) {
    conditions.push(sql`resource_type = ${query.resourceType}`);
  }
  if (query.resourceId !== undefined) {
    conditions.push(sql`resource_id = ${query.resourceId}`);
  }
  if (query.actorId !== undefined) {
    conditions.push(sql`actor_id = ${query.actorId}`);
  }
  if (query.deptId !== undefined) {
    conditions.push(sql`dept_id = ${query.deptId}`);
  }
  if (query.action !== undefined) {
    conditions.push(sql`action = ${query.action}`);
  }
  if (query.namespaceId !== undefined) {
    conditions.push(sql`namespace_id = ${query.namespaceId}`);
  }
  if (query.from !== undefined) {
    conditions.push(sql`created_at >= ${query.from}`);
  }
  if (query.to !== undefined) {
    conditions.push(sql`created_at <= ${query.to}`);
  }
  if (query.cursor !== undefined) {
    conditions.push(
      sql`(created_at, id) < (${query.cursor.createdAt}::timestamptz, ${query.cursor.id})`,
    );
  }
  return sql.join(conditions, sql` and `);
}

export class PostgresAuditRepository implements AuditLogRepository {
  constructor(private readonly db: Db) {}

  async list(query: AuditLogQuery): Promise<AuditLog[]> {
    const rows = await sql<AuditRow>`
      select ${SELECT_COLUMNS}
      from audit_logs
      where ${buildAuditListWhere(query)}
      order by created_at desc, id desc
      limit ${query.limit}
    `.execute(this.db);
    return rows.rows.map(logOf);
  }

  async findById(orgId: Id, id: Id): Promise<AuditLog | undefined> {
    const rows = await sql<AuditRow>`
      select ${SELECT_COLUMNS}
      from audit_logs
      where org_id = ${orgId} and id = ${id}
      limit 1
    `.execute(this.db);
    const row = rows.rows[0];
    return row === undefined ? undefined : logOf(row);
  }
}
