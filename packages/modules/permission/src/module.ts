import type { Db, ModuleDefinition } from "@corekg/framework";
import { PermissionService } from "./application/permission-service.js";
import { PostgresPermissionRepository } from "./infrastructure/postgres-permission.repository.js";

export function createPermissionService(db: Db): PermissionService {
  return new PermissionService(new PostgresPermissionRepository(db));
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
