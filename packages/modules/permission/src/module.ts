import type { Db, ModuleDefinition } from "@corekg/framework";
import type { NamespaceRolePort } from "./application/namespace-role.js";
import { PermissionService } from "./application/permission-service.js";
import { ResourceAclService } from "./application/resource-acl-service.js";
import { SpaceAclService } from "./application/space-acl-service.js";
import { PostgresPermissionRepository } from "./infrastructure/postgres-permission.repository.js";

/** Reviewer-role lookup shares the permission repository's subject expansion. */
export function createNamespaceRolePort(db: Db): NamespaceRolePort {
  const repo = new PostgresPermissionRepository(db);
  return { roleNames: (input) => repo.listRoleNames(input) };
}

export function createPermissionService(db: Db): PermissionService {
  return new PermissionService(new PostgresPermissionRepository(db));
}

/** Space ACL management shares the permission repository with the decision core. */
export function createSpaceAclService(db: Db): SpaceAclService {
  const repo = new PostgresPermissionRepository(db);
  return new SpaceAclService(new PermissionService(repo), repo);
}

/** Resource-level deny management; HTTP wiring lives with the owning module. */
export function createResourceAclService(db: Db): ResourceAclService {
  return new ResourceAclService(new PostgresPermissionRepository(db));
}

/**
 * Seeds built-in roles and binds existing `sys_admin` employees to `owner`.
 * New orgs created while the process is running rely on the same bootstrap
 * call until the `org.created` event lands in item 5.
 */
export function createPermissionModule(): ModuleDefinition {
  return {
    name: "permission",
    async onInit(context) {
      if (context.db === undefined) {
        context.logger.warn("permission module skipped: DATABASE_URL is not set");
        return;
      }
      await createPermissionService(context.db).seed();
    },
  };
}
