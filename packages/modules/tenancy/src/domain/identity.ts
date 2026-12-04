import type { Id } from "@corekg/shared";

export type SubjectType = "company" | "individual";

/** Global identity: one row per person, independent of any organization. */
export interface User {
  id: Id;
  publicId: string;
  /** Hint only; membership is expressed by employees + user_identifications. */
  orgId: Id | null;
  email: string | null;
  phone: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  bio: string | null;
  passwordHash: string | null;
  passwordChanged: boolean;
  lastLoginAt: Date | null;
  status: string;
}

/** A user's login identity inside one organization (company) or as an individual. */
export interface UserIdentification {
  id: Id;
  publicId: string;
  userId: Id;
  orgId: Id | null;
  subjectType: SubjectType;
  issuer: string;
  name: string;
  status: string;
  lastLoginAt: Date | null;
}

export interface ExternalIdentity {
  id: Id;
  provider: string;
  externalId: string;
  unionId: string | null;
  userId: Id;
}
