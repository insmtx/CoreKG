import type { Id } from "@corekg/shared";
import type {
  Organization,
  Principal,
  Space,
  SpaceType,
  User,
  Workspace,
} from "../domain/tenancy.js";

export type { CreateUserInput, IdentityRepository } from "./ports/identity-repository.js";
export type { PasswordHasher, TokenService } from "./ports/credentials.js";
export type { TransactionManager, TransactionScope } from "./ports/transaction.js";
export type { OrganizationRepository } from "./ports/organization-repository.js";
export type { AuthRepository } from "./ports/auth-repository.js";
export type {
  CreateLoginSettingInput,
  LoginSettingRepository,
  UpdateLoginSettingInput,
} from "./ports/login-setting-repository.js";

/** Persistence port. One implementation per store; PostgreSQL is authoritative. */
export interface TenancyRepository {
  findPrincipalByKeyHash(keyHash: string): Promise<Principal | undefined>;
  getOrganization(orgId: Id): Promise<Organization | undefined>;
  getUser(userId: Id): Promise<User | undefined>;
  listWorkspaces(orgId: Id): Promise<Workspace[]>;
  findWorkspaceByPublicId(orgId: Id, publicId: string): Promise<Workspace | undefined>;
  createWorkspace(orgId: Id, name: string): Promise<Workspace>;
  listSpaces(orgId: Id, workspaceId?: Id): Promise<Space[]>;
  findSpacesByPublicIds(orgId: Id, publicIds: string[]): Promise<Space[]>;
  findSpacesByIds(orgId: Id, ids: Id[]): Promise<Space[]>;
  createSpace(input: {
    orgId: Id;
    workspaceId: Id;
    name: string;
    type: SpaceType;
  }): Promise<Space>;
  hasOrganizations(): Promise<boolean>;
  createOrganization(name: string): Promise<Organization>;
  createUser(orgId: Id, email: string): Promise<User>;
  createApiKey(input: {
    orgId: Id;
    userId: Id;
    name: string;
    plaintext: string;
  }): Promise<void>;
}
