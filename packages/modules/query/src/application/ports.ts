import type { Transaction } from "kysely";
import type { Database, Db } from "@corekg/framework";
import type { SensitivityLevel } from "@corekg/permission";
import type { QuerySourceKind } from "../domain/query.js";

export type Trx = Transaction<Database>;
/** Reads run on either the plain pool or an open transaction. */
export type Executor = Db | Trx;

export type QuerySourceStatus = "active" | "disabled" | "archived";

/** Resolved query_sources row; display_name is coalesced to "" (column is nullable). */
export interface QuerySource {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  sourceKind: QuerySourceKind;
  ownerModule: string;
  ownerKey: string;
  displayName: string;
  capabilities: Record<string, unknown>;
  status: QuerySourceStatus;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewQuerySource {
  publicId: string;
  orgId: number;
  namespaceId: number;
  sourceKind: QuerySourceKind;
  ownerModule: string;
  ownerKey: string;
  displayName: string;
  capabilities: Record<string, unknown>;
  createdBy: number;
}

/** Active unique key (org_id, namespace_id, source_kind, owner_module, owner_key). */
export interface QuerySourceKey {
  orgId: number;
  namespaceId: number;
  sourceKind: QuerySourceKind;
  ownerModule: string;
  ownerKey: string;
}

/** Task 3 execution records (query_runs). Mirrors v3.4_0004 columns. */
export type QueryRunKind = "single" | "aggregate";
export type QueryRunStatus = "succeeded" | "failed";
export type QueryPrincipalKind = "user" | "api_key" | "plugin";

export interface QueryRun {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  principalKind: QueryPrincipalKind;
  principalId: number;
  agentId: number | null;
  runKind: QueryRunKind;
  sourceIds: number[];
  requestSummary: string;
  requestSha256: string;
  status: QueryRunStatus;
  rowCount: number;
  bytesReturned: number;
  elapsedMs: number;
  truncated: boolean;
  errorCode: string | null;
  createdAt: Date;
}

/** Same shape as QueryRun minus id/createdAt; errorCode/agentId are nullable columns. */
export type NewQueryRun = Omit<QueryRun, "id" | "createdAt">;

export interface QueryRepository {
  findActiveByKey(executor: Executor, key: QuerySourceKey): Promise<QuerySource | null>;
  findByPublicId(
    executor: Executor,
    input: { orgId: number; namespaceId: number; publicId: string },
  ): Promise<QuerySource | null>;
  insert(trx: Trx, input: NewQuerySource): Promise<QuerySource>;
  /** Idempotent re-register: refresh display_name/capabilities, back to active. */
  updateActive(
    trx: Trx,
    id: number,
    patch: { displayName: string; capabilities: Record<string, unknown>; now: Date },
  ): Promise<QuerySource>;
  setStatus(trx: Trx, id: number, status: QuerySourceStatus): Promise<void>;
  /** Non-archived sources for the namespace, ordered id asc. */
  list(executor: Executor, input: { orgId: number; namespaceId: number }): Promise<QuerySource[]>;
  insertRun(trx: Trx, input: NewQueryRun): Promise<QueryRun>;
  findRunByPublicId(
    executor: Executor,
    input: { orgId: number; namespaceId: number; publicId: string },
  ): Promise<QueryRun | null>;
  /** Newest first (created_at desc, id desc), scoped to org/namespace. */
  listRuns(
    executor: Executor,
    input: { orgId: number; namespaceId: number; limit: number; offset: number },
  ): Promise<QueryRun[]>;
  /** Sources by internal id for saved-result lineage (R13); org/ns scoped. */
  findSourcesByIds(
    executor: Executor,
    input: { orgId: number; namespaceId: number; ids: number[] },
  ): Promise<QuerySource[]>;
  insertSavedResult(trx: Trx, input: NewQuerySavedResult): Promise<QuerySavedResult>;
  /** Hard delete for the catalog-compensation path only (R7). */
  deleteSavedResult(trx: Trx, id: number): Promise<void>;
}

/** `query_saved_results` row mirror (v3.4_0004). `schema` stores { columns }. */
export type QuerySavedResultStatus = "active" | "archived" | "deleted";

export interface QuerySavedResult {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  runId: number;
  fileId: number;
  title: string;
  schema: { columns: string[] };
  rowCount: number;
  status: QuerySavedResultStatus;
  createdBy: number;
  createdAt: Date;
}

/** Same shape minus id/createdAt; fileId links the storage table snapshot. */
export type NewQuerySavedResult = Omit<QuerySavedResult, "id" | "createdAt">;

/** Structural slice of `@corekg/storage` FileService (R7); no package import needed. */
export interface FileServicePort {
  putTableSnapshot(input: {
    orgId: number;
    namespaceId: number;
    ownerKey: "query";
    purpose: "saved_result";
    filename: string;
    columns: string[];
    rows: Array<Array<string | null>>;
    sensitivity?: SensitivityLevel;
    createdBy: number;
  }): Promise<{ fileId: number; filePublicId: string }>;
  discardTableSnapshot(input: {
    orgId: number;
    namespaceId: number;
    filePublicId: string;
  }): Promise<void>;
}
