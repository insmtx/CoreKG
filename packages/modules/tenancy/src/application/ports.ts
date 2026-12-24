import type { Transaction } from "kysely";
import type { Database } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Namespace, Organization, Principal, User } from "../domain/tenancy.js";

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

export type TenancyTrx = Transaction<Database>;

/** Persistence port. One implementation per store; PostgreSQL is authoritative. */
export interface TenancyRepository {
  /** Runs namespace mutations and their audit row in one transaction when supported. */
  runInTransaction?<T>(
    fn: (repo: TenancyRepository, trx: TenancyTrx) => Promise<T>,
  ): Promise<T>;
  findPrincipalByKeyHash(keyHash: string): Promise<Principal | undefined>;
  getOrganization(orgId: Id): Promise<Organization | undefined>;
  getUser(userId: Id): Promise<User | undefined>;
  listNamespaces(orgId: Id): Promise<Namespace[]>;
  findNamespaceByPublicId(orgId: Id, publicId: string): Promise<Namespace | undefined>;
  findNamespacesByPublicIds(orgId: Id, publicIds: string[]): Promise<Namespace[]>;
  findNamespacesByIds(orgId: Id, ids: Id[]): Promise<Namespace[]>;
  /** Member public ids (employee ids) to user ids, inside one org. */
  findUserIdsByEmployeePublicIds(orgId: Id, publicIds: string[]): Promise<Map<string, Id>>;
  findEmployeePublicIdsByUserIds(orgId: Id, userIds: Id[]): Promise<Map<Id, string>>;
  createNamespace(input: {
    orgId: Id;
    name: string;
    description?: string;
    createdBy?: Id;
  }): Promise<Namespace>;
  updateNamespace(
    orgId: Id,
    publicId: string,
    patch: { name?: string; description?: string },
  ): Promise<Namespace | undefined>;
  archiveNamespace(orgId: Id, publicId: string): Promise<boolean>;
  archiveNamespaceById(orgId: Id, namespaceId: Id): Promise<boolean>;
  hasOrganizations(): Promise<boolean>;
  createOrganization(name: string): Promise<Organization>;
  renameOrganization(orgId: Id, name: string): Promise<Organization | undefined>;
  createUser(orgId: Id, email: string): Promise<User>;
  createApiKey(input: {
    orgId: Id;
    userId: Id;
    name: string;
    plaintext: string;
  }): Promise<void>;
}
