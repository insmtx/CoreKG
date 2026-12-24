export { createTenancyModule, TenancyModule, createTenancyAuthenticator } from "./module.js";
export { TenancyService } from "./application/tenancy-service.js";
export { DepartmentService } from "./application/department-service.js";
export { createSpaceDirectory } from "./space-directory.js";
export type { SpaceDirectory } from "./space-directory.js";
export { createMemberDirectory } from "./member-directory.js";
export type { MemberDirectory } from "./member-directory.js";
export { createNamespaceWriter } from "./space-writer.js";
export type { NamespaceWriter } from "./space-writer.js";
export type { SpaceAccessActor, SpaceAccessPort, SpaceAclSnapshot } from "./application/space-access.js";
export type { TenancyModuleDeps } from "./module.js";
export type { Authenticator } from "./interfaces/authentication.js";
export type { EmailSender, OAuthProvider, SmsSender } from "./application/external-ports.js";
export type { Namespace, User } from "./domain/tenancy.js";
export { createApiKeyDirectory, PostgresApiKeyDirectory } from "./infrastructure/postgres-api-key-directory.js";
export type {
  ApiKeyDirectory,
  ApiKeyDirectoryEntry,
} from "./application/api-key-directory.js";

export type { Principal } from "./domain/auth.js";
