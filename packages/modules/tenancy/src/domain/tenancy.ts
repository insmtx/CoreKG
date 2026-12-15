import type { Id } from "@corekg/shared";

export type { ExternalIdentity, SubjectType, User, UserIdentification } from "./identity.js";
export type { Department, Employee, Organization, SysRole } from "./organization.js";
export type { JwtClaims, LoginWay, Principal } from "./auth.js";
export { apiKeyPrefix, hashToken as hashApiKey } from "./auth.js";

export interface Namespace {
  id: Id;
  publicId: string;
  orgId: Id;
  name: string;
  description: string;
  status: string;
  createdAt: Date;
}
