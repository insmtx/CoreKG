import type { Trx } from "./ports.js";

export type DatabasePrincipalKind = "user" | "api_key";
export type DatabaseRecordAction = "schema" | "query" | "execute";

export interface DatabaseResultSnapshot {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
}

export interface DatabaseRecordInput {
  orgId: number;
  namespaceId: number;
  connectionId: number;
  principalKind: DatabasePrincipalKind;
  principalId: number;
  action: DatabaseRecordAction;
  sql: string;
  parameterized: boolean;
  success: boolean;
  errorCode?: string | null;
  rowCount: number;
  affectedRows?: number | null;
  elapsedMs: number;
  truncated: boolean;
  targetHash: string;
  result?: DatabaseResultSnapshot | null;
  requestPublicId?: string;
}

export interface DatabaseRecordSummary {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  connectionId: number;
  principalKind: DatabasePrincipalKind;
  principalId: number;
  action: DatabaseRecordAction;
  sql: string;
  sqlComplete: boolean;
  parameterized: boolean;
  sqlSha256: string;
  success: boolean;
  errorCode: string | null;
  rowCount: number;
  affectedRows: number | null;
  elapsedMs: number;
  truncated: boolean;
  targetHash: string;
  hasResult: boolean;
  createdAt: Date;
}

export interface DatabaseRecordRow extends DatabaseRecordSummary {
  result: DatabaseResultSnapshot | null;
  requestPublicId: string | null;
  status: "active" | "archived";
}

export interface DatabaseSavedQuery {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  connectionId: number;
  createdBy: number;
  sql: string;
  sqlSha256: string;
  status: "active" | "archived";
  createdAt: Date;
  updatedAt: Date;
}

export interface DatabaseHistoryRepository {
  insertRecord(
    trx: Trx,
    input: DatabaseRecordInput & {
      publicId: string;
      sql: string;
      sqlComplete: boolean;
      sqlSha256: string;
    },
  ): Promise<DatabaseRecordSummary>;
  trimRecords(trx: Trx, connectionId: number, keep: number): Promise<void>;
  trimSnapshots(trx: Trx, connectionId: number, keep: number): Promise<void>;
  listRecords(
    orgId: number,
    namespaceId: number,
    connectionId: number,
    targetHash: string,
    limit: number,
  ): Promise<DatabaseRecordSummary[]>;
  findRecordByPublicId(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseRecordRow | undefined>;
  insertSavedQuery(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      connectionId: number;
      actorId: number;
      sql: string;
      sqlSha256: string;
    },
  ): Promise<DatabaseSavedQuery>;
  listSavedQueries(
    orgId: number,
    namespaceId: number,
    connectionId: number,
  ): Promise<DatabaseSavedQuery[]>;
  archiveSavedQuery(
    orgId: number,
    namespaceId: number,
    connectionId: number,
    publicId: string,
  ): Promise<void>;
}
