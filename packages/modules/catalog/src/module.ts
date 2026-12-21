import { AppError, type Db, type ModuleDefinition } from "@corekg/framework";
import {
  createSensitivityGate,
  type AuthorizerPrincipal,
  type PermissionService,
  type SensitivityGate,
} from "@corekg/permission";
import { CatalogService } from "./application/catalog-service.js";
import type { SensitivityLevel } from "./domain/catalog.js";
import { PostgresCatalogRepository } from "./infrastructure/postgres-catalog.repository.js";
import {
  registerCatalogRoutes,
  type CatalogAuthorizerLike,
  type CatalogAuthenticator,
  type CatalogSpacesLike,
} from "./interfaces/catalog.routes.js";

type Resolvable<T> = T | ((db: Db) => T);

export interface CatalogModuleDeps {
  authenticator: Resolvable<CatalogAuthenticator>;
  spaces: Resolvable<CatalogSpacesLike>;
  authorizer: Resolvable<CatalogAuthorizerLike>;
  /** Defaults to createSensitivityGate(permission), else an authorizer-only gate. */
  sensitivity?: Resolvable<SensitivityGate>;
  permission?: Resolvable<PermissionService>;
}

function resolve<T>(value: Resolvable<T>, db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

/**
 * SensitivityGate equivalent to createSensitivityGate's readScope minus
 * per-resource allow ids (none exist for catalog assets): confidential needs
 * Namespace write, restricted needs sys_admin. Used only when neither
 * `sensitivity` nor `permission` is injected.
 */
export function authorizerSensitivityGate(authorizer: CatalogAuthorizerLike): SensitivityGate {
  const spaceAction = async (
    principal: AuthorizerPrincipal,
    namespaceId: number,
    action: "read" | "write",
  ): Promise<boolean> => {
    try {
      await authorizer.require({ principal, action, resourceType: "space", resourceId: namespaceId, namespaceId });
      return true;
    } catch (error) {
      if (error instanceof AppError && error.code === "permission_denied") return false;
      throw error;
    }
  };
  return {
    async requireRead(input) {
      if (input.sensitivity === "confidential") {
        await authorizer.require({
          principal: input.principal,
          action: "write",
          resourceType: "space",
          resourceId: input.namespaceId,
          namespaceId: input.namespaceId,
        });
        return;
      }
      await authorizer.require({
        principal: input.principal,
        action: "read",
        resourceType: "space",
        resourceId: input.namespaceId,
        namespaceId: input.namespaceId,
      });
      if (input.sensitivity === "restricted" && input.principal.sysRole !== "sys_admin") {
        throw new AppError("permission_denied", 403, "restricted_not_allowed");
      }
    },
    async readScope(input) {
      await authorizer.require({
        principal: input.principal,
        action: input.action,
        resourceType: "space",
        resourceId: input.namespaceId,
        namespaceId: input.namespaceId,
      });
      const levels: SensitivityLevel[] = ["public", "internal"];
      if (
        input.action === "write" ||
        (await spaceAction(input.principal, input.namespaceId, "write"))
      ) {
        levels.push("confidential");
      }
      if (input.principal.sysRole === "sys_admin") {
        levels.push("restricted");
      }
      return { levels, restrictedAllowIds: [] };
    },
  };
}

export function createCatalogModule(deps: CatalogModuleDeps): ModuleDefinition {
  return {
    name: "catalog",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("catalog module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      const authorizer = resolve(deps.authorizer, db);
      const permission = deps.permission === undefined ? undefined : resolve(deps.permission, db);
      const sensitivity =
        deps.sensitivity !== undefined
          ? resolve(deps.sensitivity, db)
          : permission !== undefined
            ? createSensitivityGate(permission)
            : // Fallback consistent with Task 2 semantics; restricted allow
              // ids need the permission service, so they stay empty here.
              authorizerSensitivityGate(authorizer);
      const service = new CatalogService({ db, repository: new PostgresCatalogRepository(db) });
      registerCatalogRoutes(app, {
        service,
        authenticator: resolve(deps.authenticator, db),
        spaces: resolve(deps.spaces, db),
        authorizer,
        sensitivity,
        listReadableNamespaceIds:
          permission === undefined
            ? // shortcut: no permission service means no namespace discovery;
              // namespace_id-scoped reads still work. Backend injects permission.
              async () => []
            : async (principal) =>
                permission.readableNamespaceIds({
                  orgId: principal.orgId,
                  subjectType: principal.kind,
                  subjectId: principal.kind === "api_key" ? principal.apiKeyId ?? 0 : principal.userId,
                  action: "read",
                }),
      });
    },
  };
}
