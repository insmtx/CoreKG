import type { Transaction } from "kysely";
import type { Database, Db } from "@corekg/framework";
import type { SensitivityLevel } from "@corekg/permission";
import type {
  CatalogAsset,
  CatalogAssetStatus,
  CatalogAssetType,
  DataClass,
  LineageGraph,
  LineageRelation,
  RetentionDeleteMode,
  RetentionPolicyValue,
} from "../domain/catalog.js";

export type Trx = Transaction<Database>;
/** Reads run on either the plain pool or an open transaction. */
export type Executor = Db | Trx;

export interface CatalogAssetInput {
  orgId: number;
  namespaceId: number;
  assetType: CatalogAssetType;
  ownerModule: string;
  ownerKey: string;
  displayName: string;
  description?: string;
  sensitivity?: string;
  retentionClass?: string;
  metadata?: Record<string, unknown>;
  createdBy?: number;
}

export interface LineageEdgeInput {
  orgId: number;
  namespaceId: number;
  fromAssetId: number;
  toAssetId: number;
  relation: LineageRelation;
  detail?: Record<string, unknown>;
  actorType?: string;
  actorId?: number;
}

export interface ListAssetsInput {
  orgId: number;
  namespaceIds: number[];
  assetTypes?: CatalogAssetType[];
  /** From SensitivityGate.readScope; apply the qualified predicate in SQL. */
  sensitivityLevels: SensitivityLevel[];
  /** Restricted-only widening ids; never widens confidential rows. */
  restrictedAllowIds: number[];
  limit: number;
  offset: number;
}

export interface GetAssetInput {
  orgId: number;
  assetPublicId: string;
  namespaceIds: number[];
}

/** Owner-key lookup used by cross-module lineage links (assetType narrows optionally). */
export interface FindAssetByKeyInput {
  orgId: number;
  namespaceId: number;
  assetType?: CatalogAssetType;
  ownerModule: string;
  ownerKey: string;
}

export interface SetRetentionOverrideInput {
  orgId: number;
  namespaceId: number;
  dataClass: DataClass;
  retainDays: number;
  deleteMode: RetentionDeleteMode;
  actorId: number;
}

export interface CatalogServicePort {
  registerAsset(input: CatalogAssetInput): Promise<CatalogAsset>;
  archiveAsset(input: { orgId: number; assetPublicId: string }): Promise<void>;
  /** Active asset by owner module/key, or null; used for lineage lookups. */
  findAssetByKey(input: FindAssetByKeyInput): Promise<CatalogAsset | null>;
  recordLineage(input: LineageEdgeInput): Promise<void>;
  traceLineage(input: { orgId: number; assetPublicId: string; depth?: number }): Promise<LineageGraph>;
  resolveRetention(input: {
    orgId: number;
    namespaceId: number;
    dataClass: DataClass;
  }): Promise<RetentionPolicyValue>;
  setRetentionOverride(input: SetRetentionOverrideInput): Promise<RetentionPolicyValue>;
  listAssets(input: ListAssetsInput): Promise<CatalogAsset[]>;
  getAsset(input: GetAssetInput): Promise<CatalogAsset>;
}

export interface NewCatalogAsset {
  publicId: string;
  orgId: number;
  namespaceId: number;
  assetType: CatalogAssetType;
  ownerModule: string;
  ownerKey: string;
  displayName: string;
  description: string | null;
  sensitivity: SensitivityLevel;
  retentionClass: DataClass;
  metadata: Record<string, unknown>;
  createdBy: number;
}

export interface RetentionPolicyRecord {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  dataClass: DataClass;
  retainDays: number;
  deleteMode: RetentionDeleteMode;
  version: number;
  status: "active" | "archived" | "deleted";
}

export interface CatalogRepository {
  findActiveByKey(
    executor: Executor,
    input: {
      orgId: number;
      namespaceId: number;
      assetType: CatalogAssetType;
      ownerModule: string;
      ownerKey: string;
    },
  ): Promise<CatalogAsset | null>;
  /** Same as findActiveByKey with assetType optional. */
  findActiveByOwner(executor: Executor, input: FindAssetByKeyInput): Promise<CatalogAsset | null>;
  insertAsset(trx: Trx, input: NewCatalogAsset): Promise<CatalogAsset>;
  setStatus(trx: Trx, assetId: number, status: CatalogAssetStatus): Promise<void>;

  findByIds(executor: Executor, orgId: number, ids: number[]): Promise<CatalogAsset[]>;
  findByPublicId(executor: Executor, orgId: number, publicId: string): Promise<CatalogAsset | null>;
  insertLineageEdge(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      fromAssetId: number;
      toAssetId: number;
      relation: LineageRelation;
      detail: Record<string, unknown>;
      actorType: string | null;
      actorId: number | null;
    },
  ): Promise<void>;
  findLineageEdges(executor: Executor, orgId: number, assetIds: number[]): Promise<
    Array<{
      fromAssetId: number;
      toAssetId: number;
      relation: LineageRelation;
      detail: Record<string, unknown>;
    }>
  >;
  listActive(executor: Executor, input: ListAssetsInput): Promise<CatalogAsset[]>;
  findActivePolicy(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    dataClass: DataClass,
  ): Promise<RetentionPolicyRecord | null>;
  insertPolicy(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      dataClass: DataClass;
      retainDays: number;
      deleteMode: RetentionDeleteMode;
      version: number;
      createdBy: number;
    },
  ): Promise<RetentionPolicyRecord>;
  archivePolicy(trx: Trx, policyId: number): Promise<void>;
}
