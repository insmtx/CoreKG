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

export type Trx = Transaction<Database>;
/** Reads run on either the plain pool or an open transaction. */
export type Executor = Db | Trx;

export interface ListFilesInput {
  orgId: number;
  namespaceId: number;
  ownerKind?: OwnerKind;
  ownerKey?: string;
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
