import type { Id } from "@corekg/shared";

export type { ExternalIdentity, SubjectType, User, UserIdentification } from "./identity.js";
export type { Department, Employee, Organization, SysRole } from "./organization.js";
export type { JwtClaims, LoginWay, Principal } from "./auth.js";
export { apiKeyPrefix, hashToken as hashApiKey } from "./auth.js";

export type SpaceType = "team" | "personal" | "company" | "graph";

export interface Workspace {
  id: Id;
  publicId: string;
  orgId: Id;
  name: string;
  status: string;
}

export interface Space {
  id: Id;
  publicId: string;
  orgId: Id;
  workspaceId: Id;
  name: string;
  description: string;
  dataSourceType: string;
  dataSourceSubtype: string;
  type: SpaceType;
  status: string;
  createdAt: Date;
}
