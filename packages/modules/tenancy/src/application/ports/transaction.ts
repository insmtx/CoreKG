import type { Id } from "@corekg/shared";
import type { Workspace } from "../../domain/tenancy.js";
import type { AuthRepository } from "./auth-repository.js";
import type { IdentityRepository } from "./identity-repository.js";
import type { LoginSettingRepository } from "./login-setting-repository.js";
import type { OrganizationRepository } from "./organization-repository.js";

/** Repositories bound to one database transaction. */
export interface TransactionScope {
  identity: IdentityRepository;
  organizations: OrganizationRepository;
  auth: AuthRepository;
  loginSettings: LoginSettingRepository;
  workspaces: { createWorkspace(orgId: Id, name: string): Promise<Workspace> };
}

/** One business use case per transaction; opened by the application layer. */
export interface TransactionManager {
  transaction<T>(fn: (scope: TransactionScope) => Promise<T>): Promise<T>;
}
