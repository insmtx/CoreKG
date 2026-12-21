import type { Db, ModuleDefinition } from "@corekg/framework";
import { AuditService } from "./application/audit-service.js";
import { PostgresAuditRepository } from "./infrastructure/postgres-audit.repository.js";
import {
  registerAuditRoutes,
  type AuditAuthenticator,
} from "./interfaces/audit.routes.js";

export interface AuditModuleDeps {
  authenticator: AuditAuthenticator | ((db: Db) => AuditAuthenticator);
}

function resolve<T>(value: T | ((db: Db) => T), db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

export function createAuditModule(deps: AuditModuleDeps): ModuleDefinition {
  return {
    name: "audit",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("audit module skipped: DATABASE_URL is not set");
        return;
      }
      const service = new AuditService(new PostgresAuditRepository(context.db));
      registerAuditRoutes(app, {
        service,
        authenticator: resolve(deps.authenticator, context.db),
      });
    },
  };
}
