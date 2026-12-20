import type { Transaction } from "kysely";
import type { Database, Db } from "@corekg/framework";
import type { SensitivityLevel } from "@corekg/permission";
import type {
  DerivativeKind,
  FileScope,
  MediaKind,
  OwnerKind,
  StoredDerivative,
  StoredFile,
} from "../domain/storage.js";
import type { PluginCollection, PluginQuota, PluginRecord } from "../domain/plugin-storage.js";

export type Trx = Transaction<Database>;
/** Reads run on either the plain pool or an open transaction. */
export type Executor = Db | Trx;

/**
 * Structural identity of the calling plugin (R9). Storage never imports
 * `@corekg/plugin`; the plugin module's `PluginRuntimePrincipal` is assignable.
 */
export interface PluginStoragePrincipal {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  tokenId?: string;
}

/** A query predicate already validated against the collection's declared fields. */
export interface ResolvedCondition {
  field: string;
  op: "eq" | "gte" | "lte";
  value: unknown;
  numeric: boolean;
}

export interface QueryRecordsInput {
  orgId: number;
  namespaceId: number;
  collectionId: number;
  conditions: ResolvedCondition[];
  limit: number;
  offset: number;
}

export interface NewPluginCollection {
  publicId: string;
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  name: string;
  indexedFields: string[];
  quotaRecords: number | null;
  quotaBytes: number | null;
  createdBy: number;
}

export interface NewPluginRecord {
  publicId: string;
  orgId: number;
  namespaceId: number;
  collectionId: number;
  data: Record<string, unknown>;
  createdBy: number;
}

/** Quota accounting only; every query is org/namespace/plugin scoped in SQL. */
export interface PluginQuotaRepository {
  find(executor: Executor, orgId: number, namespaceId: number, pluginKey: string): Promise<PluginQuota | null>;
  upsert(
    trx: Trx,
    input: { orgId: number; namespaceId: number; pluginKey: string; maxBytes: number; maxRecords: number; actorId: number },
  ): Promise<PluginQuota>;
  /** Active plugin file bytes (owner_kind='plugin', owner_key=pluginKey). */
  sumActiveFileBytes(executor: Executor, orgId: number, namespaceId: number, pluginKey: string): Promise<number>;
  /** Collection ceilings for the record quota check, scoped to the plugin. */
  findCollectionQuota(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    pluginKey: string,
    collectionId: number,
  ): Promise<{ quotaRecords: number | null; quotaBytes: number | null } | null>;
  /** Active record count and serialized bytes in a collection, minus one excluded row. */
  recordStats(
    executor: Executor,
    collectionId: number,
    excludeRecordId: number | null,
  ): Promise<{ count: number; bytes: number }>;
  lockQuota(trx: Trx, orgId: number, namespaceId: number, pluginKey: string): Promise<void>;
  lockCollection(trx: Trx, collectionId: number): Promise<void>;
}

/** Collections + records; the service owns transactions, the repo runs scoped SQL. */
export interface PluginCollectionRepository {
  insertCollection(trx: Trx, input: NewPluginCollection): Promise<PluginCollection>;
  findActiveCollection(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    pluginKey: string,
    publicId: string,
  ): Promise<PluginCollection | null>;
  listActiveCollections(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    pluginKey: string,
  ): Promise<PluginCollection[]>;
  markCollectionDeleted(trx: Trx, collectionId: number): Promise<void>;
  deleteCollectionRecords(trx: Trx, collectionId: number): Promise<void>;
  findActiveRecord(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    collectionId: number,
    publicId: string,
  ): Promise<PluginRecord | null>;
  insertRecord(trx: Trx, input: NewPluginRecord): Promise<PluginRecord>;
  updateRecord(trx: Trx, recordId: number, data: Record<string, unknown>, now: Date): Promise<PluginRecord>;
  markRecordDeleted(trx: Trx, recordId: number): Promise<void>;
  queryRecords(executor: Executor, input: QueryRecordsInput): Promise<PluginRecord[]>;
}

export interface ListFilesInput {
  orgId: number;
  namespaceId: number;
  ownerKind?: OwnerKind;
  ownerKey?: string;
  /** Exact-filename filter (federated-query object_files adapter, R10). */
  filename?: string;
  mediaKind?: MediaKind;
  /** From SensitivityGate.readScope; apply the qualified predicate in SQL. */
  sensitivityLevels: SensitivityLevel[];
  /** Restricted-only widening ids; never widens confidential rows. */
  restrictedAllowIds: number[];
  limit: number;
  offset: number;
}

export interface GetFileInput extends FileScope {
  publicId: string;
}

export interface RegisterDerivativeInput {
  orgId: number;
  namespaceId: number;
  filePublicId: string;
  derivativeKind: DerivativeKind;
  body: AsyncIterable<Uint8Array> | Buffer;
  mimeType: string;
  metadata?: Record<string, unknown>;
  createdBy?: number;
}

export interface RegisterBundleInput {
  orgId: number;
  namespaceId: number;
  displayName: string;
  filePublicIds: string[];
  createdBy: number;
  sensitivity?: SensitivityLevel;
}

export interface NewStorageFile {
  publicId: string;
  orgId: number;
  namespaceId: number;
  ownerKind: OwnerKind;
  ownerKey: string;
  purpose: string;
  filename: string;
  mimeType: string;
  mediaKind: MediaKind;
  sizeBytes: number;
  sha256: string;
  storageUri: string;
  sensitivity: SensitivityLevel;
  metadata: Record<string, unknown>;
  retentionClass: string;
  expiresAt: Date | null;
  createdBy: number;
}

export interface NewMediaDerivative {
  publicId: string;
  orgId: number;
  namespaceId: number;
  fileId: number;
  derivativeKind: DerivativeKind;
  storageUri: string;
  mimeType: string | null;
  sizeBytes: number;
  metadata: Record<string, unknown>;
}

/** One (org, namespace, retention_class) bucket the cleanup task resolves a policy for. */
export interface RetentionGroup {
  orgId: number;
  namespaceId: number;
  retentionClass: string;
}

export interface ListRetentionCandidatesInput extends RetentionGroup {
  retainDays: number;
  now: Date;
}

export interface PurgeableDerivative {
  id: number;
  storageUri: string;
}

/**
 * Storage rows only. The repository never opens transactions; the service
 * passes the caller's trx into writes and an Executor into reads.
 */
export interface FileRepository {
  insertFile(trx: Trx, input: NewStorageFile): Promise<StoredFile>;
  findScoped(executor: Executor, input: GetFileInput): Promise<StoredFile | null>;
  findActiveByPublicIds(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    publicIds: string[],
  ): Promise<StoredFile[]>;
  listActive(executor: Executor, input: ListFilesInput): Promise<StoredFile[]>;
  markDeleted(trx: Trx, fileId: number): Promise<void>;
  /** Hard delete for compensation paths only; business deletes go through markDeleted. */
  deleteFile(trx: Trx, fileId: number): Promise<void>;
  insertDerivative(trx: Trx, input: NewMediaDerivative): Promise<StoredDerivative>;
  listDerivatives(executor: Executor, fileId: number): Promise<StoredDerivative[]>;
  /** Cleanup queries below see/write storage_uri; never exposed publicly. */
  listRetentionGroups(executor: Executor, orgId: number | undefined): Promise<RetentionGroup[]>;
  listRetentionCandidates(
    executor: Executor,
    input: ListRetentionCandidatesInput,
  ): Promise<StoredFile[]>;
  markExpired(trx: Trx, fileId: number): Promise<void>;
  expireDerivatives(trx: Trx, fileId: number): Promise<void>;
  listPurgeableDerivatives(executor: Executor, fileId: number): Promise<PurgeableDerivative[]>;
  markPurged(trx: Trx, fileId: number): Promise<void>;
  purgeDerivatives(trx: Trx, fileId: number): Promise<void>;
}
