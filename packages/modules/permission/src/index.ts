export { createPermissionModule, createPermissionService } from "./module.js";
export { PermissionService } from "./application/permission-service.js";
export type { VisibleIdsInput } from "./application/permission-service.js";
export type { PermissionRepository } from "./application/ports.js";
export type {
  AclRow,
  CheckInput,
  Decision,
  ResourceRef,
  RoleBinding,
  Subject,
  VisibleSet,
} from "./domain/permission.js";
