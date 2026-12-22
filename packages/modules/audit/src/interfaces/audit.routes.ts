import { AppError, type AppServer } from "@corekg/framework";
import {
  auditLogExportQuerySchema,
  auditLogListQuerySchema,
  type AuditLogResponse,
} from "@corekg/contracts";
import type { FastifyRequest } from "fastify";
import type { AuditService } from "../application/audit-service.js";
import type { AuditLog } from "../domain/audit-log.js";

export interface AuditPrincipal {
  orgId: number;
  userId: number;
  sysRole?: string | undefined;
}

export interface AuditAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): AuditPrincipal;
}

export interface AuditRouteDeps {
  service: AuditService;
  authenticator: AuditAuthenticator;
}

function requireAdmin(principal: AuditPrincipal): void {
  if (principal.sysRole !== "sys_admin") {
    throw new AppError("permission_denied", 403, "permission_denied");
  }
}

function logDto(log: AuditLog): AuditLogResponse {
  return {
    id: String(log.id),
    org_id: String(log.orgId),
    dept_id: log.deptId === null ? null : String(log.deptId),
    namespace_id: log.namespaceId === null ? null : String(log.namespaceId),
    actor_id: log.actorId === null ? null : String(log.actorId),
    action: log.action,
    resource_type: log.resourceType,
    resource_id: log.resourceId === null ? null : String(log.resourceId),
    before: log.before,
    after: log.after,
    decision: log.decision,
    trace_id: log.traceId,
    created_at: log.createdAt.toISOString(),
  };
}

export function registerAuditRoutes(app: AppServer, deps: AuditRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.get("/v3/audit-logs", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    requireAdmin(principal);
    const parsed = auditLogListQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_query");
    }
    const query = parsed.data;
    const page = await deps.service.list({
      orgId: principal.orgId,
      ...(query.resource_type === undefined ? {} : { resourceType: query.resource_type }),
      ...(query.resource_id === undefined ? {} : { resourceId: query.resource_id }),
      ...(query.actor_id === undefined ? {} : { actorId: query.actor_id }),
      ...(query.dept_id === undefined ? {} : { deptId: query.dept_id }),
      ...(query.action === undefined ? {} : { action: query.action }),
      ...(query.namespace_id === undefined ? {} : { namespaceId: query.namespace_id }),
      ...(query.from === undefined ? {} : { from: query.from }),
      ...(query.to === undefined ? {} : { to: query.to }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    });
    return { items: page.items.map(logDto), next_cursor: page.nextCursor };
  });

  app.get("/v3/audit-logs/export", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    requireAdmin(principal);
    const parsed = auditLogExportQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_query");
    }
    const query = parsed.data;
    const result = await deps.service.export({
      orgId: principal.orgId,
      ...(query.resource_type === undefined ? {} : { resourceType: query.resource_type }),
      ...(query.resource_id === undefined ? {} : { resourceId: query.resource_id }),
      ...(query.actor_id === undefined ? {} : { actorId: query.actor_id }),
      ...(query.dept_id === undefined ? {} : { deptId: query.dept_id }),
      ...(query.action === undefined ? {} : { action: query.action }),
      ...(query.namespace_id === undefined ? {} : { namespaceId: query.namespace_id }),
      ...(query.from === undefined ? {} : { from: query.from }),
      ...(query.to === undefined ? {} : { to: query.to }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      format: query.format,
    });
    return reply
      .type(result.contentType)
      .header("content-disposition", `attachment; filename="${result.filename}"`)
      .header("x-export-count", String(result.count))
      .send(result.body);
  });

  app.get("/v3/audit-logs/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    requireAdmin(principal);
    const { id } = request.params as { id: string };
    const parsed = Number(id);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new AppError("invalid_argument", 400, "invalid_audit_log_id");
    }
    const log = await deps.service.get(principal.orgId, parsed);
    return logDto(log);
  });
}
