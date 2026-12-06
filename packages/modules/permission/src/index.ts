export { createPermissionModule, createPermissionService, createSpaceAclService } from "./module.js";
export { SpaceAclService } from "./application/space-acl-service.js";
export type { SpaceAcl, SpaceAclActor } from "./application/space-acl-service.js";
export { createRetrievalAcl } from "./retrieval-acl.js";
export type { RetrievalAclPort, RetrievalAclSubject } from "./retrieval-acl.js";
export { createPostgresReadFilter } from "./infrastructure/postgres-read-filter.js";
export { createAuthorizer } from "./application/authorizer.js";
export type {
  AuthorizeInput,
  Authorizer,
  AuthorizerPrincipal,
} from "./application/authorizer.js";
export { PermissionService } from "./application/permission-service.js";
export type { VisibleIdsInput } from "./application/permission-service.js";
export type {
  PermissionRepository,
  ReadAlias,
  ReadFilter,
} from "./application/ports.js";
export type {
  AclRow,
  CheckInput,
  Decision,
  ResourceRef,
  RoleBinding,
  Subject,
  VisibleSet,
} from "./domain/permission.js";
