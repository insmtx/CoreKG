import type { Id } from "@corekg/shared";

export interface ApiKeyDirectoryEntry {
  id: Id;
  publicId: string;
  name: string;
}

export interface ApiKeyDirectory {
  resolve(orgId: Id, publicIds: string[]): Promise<Map<string, ApiKeyDirectoryEntry>>;
  list(orgId: Id): Promise<ApiKeyDirectoryEntry[]>;
}
