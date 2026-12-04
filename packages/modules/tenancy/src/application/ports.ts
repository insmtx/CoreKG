import type { Id } from "@corekg/shared";
import type {
  Organization,
  Principal,
  Space,
  SpaceType,
  User,
  Workspace,
} from "../domain/tenancy.js";

/** Persistence port. One implementation per store; PostgreSQL is authoritative. */
export interface TenancyRepository {
  findPrincipalByKeyHash(keyHash: string): Promise<Principal | undefined>;
  getOrganization(orgId: Id): Promise<Organization | undefined>;
  getUser(userId: Id): Promise<User | undefined>;
  listWorkspaces(orgId: Id): Promise<Workspace[]>;
  findWorkspaceByPublicId(orgId: Id, publicId: string): Promise<Workspace | undefined>;
  createWorkspace(orgId: Id, name: string): Promise<Workspace>;
  listSpaces(orgId: Id, workspaceId?: Id): Promise<Space[]>;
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
