import type { Transaction } from "kysely";
import type { Database, Db, NamespacePluginGate } from "@corekg/framework";
import type { Source, SourceStatus, SourceType, SyncMode, SyncRecord } from "../domain/source.js";
import type { DatabaseConnectionResolver } from "./connection-ports.js";

export type Trx = Transaction<Database>;

export type ExternalItemDetail =
  | { url: string; contentField: string; authRef?: string; kind?: "field" }
  | { kind: "gmail_message"; url: string; authRef: string }
  | {
      kind: "google_drive";
      downloadUrl: string;
      exportUrl?: string;
      mimeType: string;
      exportMimeType?: string;
      authRef: string;
    };

export interface ExternalItem {
  externalId: string;
  title?: string;
  mimeType?: string;
  revision?: string;
  /** Connectors that carry the payload inline (manual) use this instead of url. */
  content?: string;
  url?: string;
  /** Marks an item removed at the source; sync soft-deletes its document. */
  deleted?: boolean;
  /** Set by list-time connectors that resolve the body through a detail call. */
  detail?: ExternalItemDetail;
}

export interface SourceConnector {
  readonly type: SourceType;
  validateConfig(config: unknown): void;
  list(input: {
    sourceId: number;
    config: unknown;
    cursor: unknown;
    limit: number;
  }): Promise<{ items: ExternalItem[]; nextCursor: unknown; exhausted: boolean }>;
  fetch(item: ExternalItem): Promise<{ bytes: Buffer; mime: string; revision?: string }>;
  /** Database sources only: allowlisted tables and read-only paged browsing. */
  listTables?(
    config: unknown,
  ): Array<{ name: string; primaryKey?: string; keyColumns?: string[]; columns: string[] }>;
  readRows?(
    config: unknown,
    table: string,
    offset: number,
    limit: number,
  ): Promise<{ columns: string[]; rows: string[][] }>;
}

export interface SourceVersion {
  id: number;
  sourceId: number;
  externalId: string;
  externalRevision: string;
  contentHash: string;
  mimeType: string;
  storageUri: string;
  documentId: number | null;
  documentVersionId: number | null;
  documentPublicId: string | null;
}

export interface CreateSourceInput {
  publicId: string;
  orgId: number;
  namespaceId: number;
  sourceType: SourceType;
  name: string;
  config: unknown;
  syncMode: SyncMode;
  scheduleCron: string;
  createdBy: number;
}

export interface UpdateSourceInput {
  name?: string;
  config?: unknown;
  syncMode?: SyncMode;
  scheduleCron?: string;
  status?: Exclude<SourceStatus, "deleted">;
}

export interface SourceRepository {
  create(input: CreateSourceInput): Promise<Source>;
  findById(id: number): Promise<Source | undefined>;
  findByPublicId(orgId: number, publicId: string): Promise<Source | undefined>;
  list(namespaceId: number): Promise<Source[]>;
  update(id: number, input: UpdateSourceInput): Promise<Source | undefined>;
  softDelete(id: number): Promise<void>;
  setSyncState(
    sourceId: number,
    syncStatus: Source["syncStatus"],
    lastSyncAt?: Date,
  ): Promise<void>;

  createSyncRecord(input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    sourceId: number;
    mode: string;
    cursorBefore: unknown;
  }): Promise<SyncRecord>;
  findSyncRecord(id: number): Promise<SyncRecord | undefined>;
  attachJob(recordId: number, jobId: number): Promise<void>;
  finishSyncRecord(
    trx: Trx,
    recordId: number,
    input: {
      result: Exclude<SyncRecord["result"], "running">;
      createdCount: number;
      updatedCount: number;
      deletedCount: number;
      failedCount: number;
      error: string;
      cursorAfter: unknown;
    },
  ): Promise<void>;

  getCursor(sourceId: number): Promise<unknown>;
  setCursor(sourceId: number, cursor: unknown): Promise<void>;

  findVersionByHash(
    sourceId: number,
    externalId: string,
    contentHash: string,
  ): Promise<SourceVersion | undefined>;
  latestVersion(sourceId: number, externalId: string): Promise<SourceVersion | undefined>;
  insertVersion(input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    sourceId: number;
    externalId: string;
    externalRevision: string;
    contentHash: string;
    mimeType: string;
    storageUri: string;
    documentId: number;
    documentVersionId: number;
  }): Promise<SourceVersion>;
  listTrackedDocuments(
    sourceId: number,
  ): Promise<Array<{ externalId: string; documentId: number; documentPublicId: string }>>;
}

/** Document writes needed by sync; implemented by the document module. */
export interface DocumentIngestPort {
  create(input: {
    orgId: number;
    namespaceId: number;
    sourceId: number;
    title: string;
    fileName: string;
    mimeType: string;
    body: Buffer;
    actorId: number;
  }): Promise<IngestResult>;
  addVersion(input: {
    orgId: number;
    namespaceId: number;
    documentPublicId: string;
    fileName: string;
    mimeType: string;
    body: Buffer;
    actorId: number;
  }): Promise<IngestResult>;
  delete(input: { orgId: number; namespaceId: number; publicId: string }): Promise<void>;
}

export interface IngestResult {
  documentId: number;
  documentPublicId: string;
  versionId: number;
  storageUri: string;
  contentHash: string;
  created: boolean;
}

export interface SyncJobQueue {
  submit(input: {
    queue: string;
    jobType: string;
    orgId: number;
    namespaceId: number;
    idempotencyKey: string;
    payload: unknown;
    maxAttempts: number;
  }): Promise<{ created: boolean; job: { id: number } }>;
}

export interface SourceServiceDeps {
  db: Db;
  repository: SourceRepository;
  connectors: Map<SourceType, SourceConnector>;
  jobs: SyncJobQueue;
  gate?: NamespacePluginGate;
  connections?: DatabaseConnectionResolver;
}

export interface SyncServiceDeps {
  db: Db;
  repository: SourceRepository;
  connectors: Map<SourceType, SourceConnector>;
  documents: DocumentIngestPort;
  outbox: import("@corekg/framework").OutboxWriter;
  gate?: NamespacePluginGate;
  pageSize?: number;
  /** Resolves connection-backed configs once per run (see SourceService.effectiveConfig). */
  configResolver?: (source: Source) => Promise<unknown>;
}
