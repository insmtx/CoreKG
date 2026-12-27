export {
  createNamespaceRolePort,
  createPermissionModule,
  createPermissionService,
  createResourceAclService,
  createSpaceAclService,
} from "./module.js";
export { satisfiesReviewerRole } from "./application/namespace-role.js";
export type {
  NamespaceRolePort,
  ReviewerRoleRequirement,
} from "./application/namespace-role.js";
export { ResourceAclService } from "./application/resource-acl-service.js";
export type { ResourceAcl } from "./application/resource-acl-service.js";
export type { ResourceAclState, ResourceAclTarget } from "./application/ports.js";
export { SpaceAclService } from "./application/space-acl-service.js";
export type { SpaceAcl, SpaceAclActor } from "./application/space-acl-service.js";
export { createRetrievalAcl } from "./retrieval-acl.js";
export type { RetrievalAclPort, RetrievalAclSubject } from "./retrieval-acl.js";
export { createPostgresReadFilter } from "./infrastructure/postgres-read-filter.js";
export { createChunkAclResolver } from "./infrastructure/postgres-chunk-acl-resolver.js";
export type { ChunkAcl, ChunkAclResolver } from "./infrastructure/postgres-chunk-acl-resolver.js";
export { createAuthorizer } from "./application/authorizer.js";
export type {
  AuthorizeInput,
  Authorizer,
  AuthorizerPrincipal,
} from "./application/authorizer.js";
export { createGraphReadContextAuthority } from "./application/authorized-graph-read.js";
export type {
  AuthorizedGraphReadContext,
  GraphReadContextAuthority,
} from "./application/authorized-graph-read.js";
export { PermissionService } from "./application/permission-service.js";
export type { VisibleIdsInput } from "./application/permission-service.js";
export { createSensitivityGate, SENSITIVITY_LEVELS } from "./application/sensitivity-gate.js";
export type {
  ReadScopeInput,
  RequireReadInput,
  SensitivityGate,
  SensitivityLevel,
  SensitivityReadScope,
} from "./application/sensitivity-gate.js";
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
