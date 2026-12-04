import { createHash } from "node:crypto";
import type { Id } from "@corekg/shared";

export type SpaceType = "team" | "personal" | "company";

export interface Organization {
  id: Id;
  publicId: string;
  name: string;
  status: string;
}

export interface User {
  id: Id;
  publicId: string;
  orgId: Id;
  email: string;
  displayName: string | null;
  status: string;
}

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
  type: SpaceType;
  status: string;
}

/** Authenticated caller resolved from an API key. */
export interface Principal {
  orgId: Id;
  userId: Id;
  apiKeyId: Id;
}

/** Plaintext keys exist only at creation time; the database stores the hash. */
export function hashApiKey(plaintext: string): string {
  return createHash("sha256").update(plaintext).digest("hex");
}

export function apiKeyPrefix(plaintext: string): string {
  return plaintext.slice(0, 8);
}
