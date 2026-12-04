import type { Id } from "@corekg/shared";
import type { ExternalIdentity, User, UserIdentification } from "../../domain/identity.js";

export interface CreateUserInput {
  email?: string;
  phone?: string;
  displayName?: string;
  passwordHash?: string;
}

/** Global identity storage: users, their UINs and third-party bindings. */
export interface IdentityRepository {
  findUserByEmail(email: string): Promise<User | undefined>;
  findUserByPublicId(publicId: string): Promise<User | undefined>;
  findUserByPhone(phone: string): Promise<User | undefined>;
  findUserById(id: Id): Promise<User | undefined>;
  createUser(input: CreateUserInput): Promise<User>;
  updateUserPassword(id: Id, passwordHash: string): Promise<void>;
  updateUserLastLogin(id: Id): Promise<void>;
  updateUserStatus(id: Id, status: string): Promise<void>;
  updateUserProfile(
    id: Id,
    input: Partial<Pick<User, "displayName" | "avatarUrl" | "bio" | "phone">>,
  ): Promise<User>;
  findUinById(id: Id): Promise<UserIdentification | undefined>;
  findUinByPublicId(publicId: string): Promise<UserIdentification | undefined>;
  /** `issuer` undefined returns UINs across issuers (switch list). */
  listUins(userId: Id, issuer?: string): Promise<UserIdentification[]>;
  createUin(input: {
    userId: Id;
    orgId: Id | null;
    subjectType: "company" | "individual";
    issuer: string;
    name: string;
  }): Promise<UserIdentification>;
  findExternalIdentity(provider: string, externalId: string): Promise<ExternalIdentity | undefined>;
  createExternalIdentity(input: {
    provider: string;
    externalId: string;
    unionId?: string;
    userId: Id;
  }): Promise<void>;
}
