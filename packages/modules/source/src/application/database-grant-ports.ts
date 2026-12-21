import type {
  DatabaseConnectionGrant,
  DatabaseDefaultGrantLevel,
  DatabaseGrantLevel,
} from "../domain/database-grant.js";
import type { Trx } from "./ports.js";

export interface ApiKeyDirectoryEntry {
  id: number;
  publicId: string;
  name: string;
}

export interface ApiKeyDirectory {
  resolve(orgId: number, publicIds: string[]): Promise<Map<string, ApiKeyDirectoryEntry>>;
  list(orgId: number): Promise<ApiKeyDirectoryEntry[]>;
}

export interface DatabaseGrantOverrideView {
  apiKeyId: number;
  apiKeyPublicId: string;
  apiKeyName: string;
  level: DatabaseGrantLevel;
}

export interface DatabaseGrantSummary {
  defaultLevel: DatabaseGrantLevel;
  overrides: DatabaseGrantOverrideView[];
}

export interface DatabaseGrantEffects {
  applyLevelChange(
    trx: Trx,
    input: {
      connectionId: number;
      apiKeyId: number | null;
      before: DatabaseGrantLevel;
      after: DatabaseGrantLevel;
    },
  ): Promise<void>;
  completeAccessRequest(
    trx: Trx,
    input: {
      requestPublicId: string;
      apiKeyId: number;
      connectionId: number;
    },
  ): Promise<void>;
}

export interface DatabaseGrantRepository {
  listActiveByConnection(
    orgId: number,
    namespaceId: number,
    connectionId: number,
  ): Promise<DatabaseConnectionGrant[]>;
  upsertDefault(
    trx: Trx,
    input: {
      orgId: number;
      namespaceId: number;
      connectionId: number;
      level: DatabaseDefaultGrantLevel;
      actorId: number;
    },
  ): Promise<DatabaseConnectionGrant>;
  removeDefault(
    trx: Trx,
    input: { orgId: number; namespaceId: number; connectionId: number },
  ): Promise<void>;
  upsertOverride(
    trx: Trx,
    input: {
      orgId: number;
      namespaceId: number;
      connectionId: number;
      apiKeyId: number;
      level: DatabaseGrantLevel;
      actorId: number;
    },
  ): Promise<DatabaseConnectionGrant>;
  removeOverride(
    trx: Trx,
    input: {
      orgId: number;
      namespaceId: number;
      connectionId: number;
      apiKeyId: number;
    },
  ): Promise<void>;
}
