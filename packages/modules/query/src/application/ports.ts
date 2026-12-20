import type { Transaction } from "kysely";
import type { Database, Db } from "@corekg/framework";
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

/** Task 3 extends this interface with run-record methods (additive, same file). */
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
}
