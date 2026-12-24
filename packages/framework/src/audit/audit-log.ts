import type { Transaction } from "kysely";
import { sql } from "kysely";
import type { Database } from "../db/client.js";
import { getRequestContext } from "../context/request-context.js";

export interface AuditEntry {
  orgId: number;
  namespaceId?: number | null;
  actorId?: number | null;
  action: string;
  resourceType: string;
  resourceId?: number | null;
  before?: unknown;
  after?: unknown;
  decision?: unknown;
  traceId?: string;
}

const REDACTED = "[REDACTED]";

const SENSITIVE_KEYS = new Set([
  "content",
  "body",
  "sql",
  "rawsql",
  "sqltext",
  "filecontent",
  "filebody",
  "privatekey",
  "accesskey",
  "secretkey",
]);

const SENSITIVE_KEY_PARTS = [
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "authorization",
  "cookie",
  "credential",
  "email",
  "phone",
  "mobile",
  "dsn",
  "connectionstring",
];

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Sensitive keys lose their value everywhere; ordinary fields stay intact. */
export function isSensitiveAuditKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (normalized === "sqlsha256" || normalized === "sqlhash" || normalized === "contenthash") {
    return false;
  }
  if (SENSITIVE_KEYS.has(normalized)) {
    return true;
  }
  return SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part));
}

/**
 * Recursively masks credentials, contact fields, file contents, raw SQL and
 * DSNs before audit payloads are persisted or returned to readers.
 */
export function redactAuditValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return REDACTED;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactAuditValue(item));
  }
  if (typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return value;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveAuditKey(key)) {
      out[key] = item === null || item === undefined ? item : REDACTED;
    } else {
      out[key] = redactAuditValue(item);
    }
  }
  return out;
}

/**
 * Appends one audit row inside the caller's business transaction, so a
 * destructive write and its evidence commit or roll back together.
 */
export async function writeAuditLog(
  trx: Transaction<Database>,
  entry: AuditEntry,
): Promise<void> {
  const before = entry.before === undefined ? null : JSON.stringify(redactAuditValue(entry.before));
  const after = entry.after === undefined ? null : JSON.stringify(redactAuditValue(entry.after));
  const decision =
    entry.decision === undefined ? null : JSON.stringify(redactAuditValue(entry.decision));
  await sql`
    insert into audit_logs (
      org_id, namespace_id, actor_id, action, resource_type, resource_id,
      "before", "after", decision, trace_id, dept_id
    ) values (
      ${entry.orgId}, ${entry.namespaceId ?? null}, ${entry.actorId ?? null},
      ${entry.action}, ${entry.resourceType}, ${entry.resourceId ?? null},
      ${before}::jsonb,
      ${after}::jsonb,
      ${decision}::jsonb,
      ${entry.traceId ?? getRequestContext()?.traceId ?? null},
      (
        select d.id
        from employees e
        join employee_departments ed on ed.employee_id = e.id
        join departments d on d.id = ed.department_id
        where e.org_id = ${entry.orgId}
          and e.user_id = ${entry.actorId ?? 0}
          and e.status = 'active'
          and d.status = 'active'
        order by ed.is_primary desc, d.id
        limit 1
      )
    )
  `.execute(trx);
}
