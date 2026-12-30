import type { Transaction } from "kysely";
import type {
  Database,
  Db,
  NamespacePluginGate,
  ObjectStoragePort,
  OutboxWriter,
} from "@corekg/framework";
import type { Document, DocumentNode, DocumentVersion } from "../domain/document.js";
import type { ExcelColumn, ExcelSheet, ExcelSheetInput } from "../domain/excel.js";
import type { QaPair } from "../domain/qa-pair.js";
import type { Tag, TagGroup, TagTreeNode, TagWithGroup } from "../domain/tag.js";
import type { UploadKind, UploadRecord } from "../domain/upload.js";

export type Trx = Transaction<Database>;

export interface DocumentTreeNode extends DocumentNode {
  parentPublicId: string | null;
  documentPublicId: string | null;
}

export interface VersionUpload {
  actorId: number;
  mimeType: string;
  fileName: string;
  body: Buffer;
}

export interface CreateDocumentInput extends VersionUpload {
  orgId: number;
  namespaceId: number;
  title: string;
  parentId: number | null;
  /** Set when a source sync creates the document; uploads leave it undefined. */
  sourceId?: number | null;
}

export interface CreateDocumentResult {
  document: Document;
  version: DocumentVersion;
  created: boolean;
  runId?: string;
}

export interface ListDocumentsFilter {
  parentId?: number | null;
  q?: string;
  cursor?: number;
  limit: number;
}

export interface DocumentRepository {
  createDocument(trx: Trx, input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    sourceId: number | null;
    title: string;
    mimeType: string;
    metadata?: unknown;
  }): Promise<Document>;
  createVersion(trx: Trx, input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    documentId: number;
    versionNo: number;
    contentHash: string;
    size: number;
    mimeType: string;
    storageUri: string;
  }): Promise<DocumentVersion>;
  findDocumentAnyStatus(orgId: number, namespaceId: number, publicId: string): Promise<Document | undefined>;
  findDocumentByPublicId(orgId: number, publicId: string): Promise<Document | undefined>;
  findDocumentById(id: number): Promise<Document | undefined>;
  listDocuments(namespaceId: number, filter: ListDocumentsFilter): Promise<Document[]>;
  findVersionByHash(documentId: number, contentHash: string): Promise<DocumentVersion | undefined>;
  findVersionByNamespaceHash(
    namespaceId: number,
    contentHash: string,
  ): Promise<DocumentVersion | undefined>;
  findVersionByNo(documentId: number, versionNo: number): Promise<DocumentVersion | undefined>;
  findVersionById(id: number, trx?: Trx): Promise<DocumentVersion | undefined>;
  setIndexStatus(
    versionId: number,
    status: DocumentVersion["indexStatus"],
    error: string,
  ): Promise<void>;
  /** Fenced pipeline publish: indexed + published_run_id inside the publish transaction. */
  markPublished(trx: Trx, input: { versionId: number; runId: number }): Promise<void>;
  setIndexStats(
    versionId: number,
    stats: { chunkCount: number; durationMs: number },
  ): Promise<void>;
  listVersions(documentId: number): Promise<DocumentVersion[]>;
  setCurrentVersion(trx: Trx, documentId: number, versionId: number): Promise<{ previousVersionId: number | null }>;
  markDeleted(trx: Trx, documentId: number, now: Date): Promise<void>;
  invalidateEvidences(trx: Trx, documentId: number): Promise<number>;
  storageUris(documentId: number): Promise<string[]>;
  purge(trx: Trx, documentId: number): Promise<void>;
  findNodeByName(namespaceId: number, parentId: number | null, name: string): Promise<DocumentNode | undefined>;
  findNode(orgId: number, namespaceId: number, publicId: string): Promise<DocumentNode | undefined>;
  findNodeByPublicId(orgId: number, publicId: string): Promise<DocumentNode | undefined>;
  findNodeById(id: number): Promise<DocumentNode | undefined>;
  createNode(trx: Trx, input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    documentId: number | null;
    parentId: number | null;
    name: string;
    isDir: boolean;
    sort?: number | undefined;
  }): Promise<DocumentNode>;
  tree(namespaceId: number, parentId: number | null): Promise<DocumentTreeNode[]>;
  renameNode(trx: Trx, nodeId: number, name: string): Promise<DocumentNode>;
  moveNode(trx: Trx, nodeId: number, parentId: number | null): Promise<DocumentNode>;
  isDescendant(namespaceId: number, nodeId: number, candidateParentId: number): Promise<boolean>;
  deleteNode(trx: Trx, nodeId: number, now: Date): Promise<void>;
}

/** Implemented by the pipeline module; starts the single ingestion run for a version. */
export interface PipelineStarter {
  start(input: {
    origin: "initial" | "reparse";
    idempotencyKey?: string;
    orgId: number;
    namespaceId: number;
    documentId: number;
    versionId: number;
    mimeType: string;
    fileName: string;
    contentKind: "text" | "excel";
    actorId?: number;
  }): Promise<{ runPublicId: string; runId: number }>;
}

export interface ExcelVersionRef {
  documentId: number;
  documentVersionId: number;
  orgId: number;
  namespaceId?: number;
}

/** Excel sheet storage plus the generated read-only table access used by QA. */
export interface ExcelTableRepository {
  importSheets(
    trx: Trx,
    version: ExcelVersionRef,
    sheets: ExcelSheetInput[],
  ): Promise<ExcelSheet[]>;
  listSheets(documentId: number): Promise<ExcelSheet[]>;
  listSheetsByNamespace(
    orgId: number,
    namespaceId: number,
  ): Promise<Array<{ sheet: ExcelSheet; documentPublicId: string; documentTitle: string }>>;
  findSheet(orgId: number, publicId: string): Promise<ExcelSheet | undefined>;
  findSheets(orgId: number, publicIds: string[]): Promise<ExcelSheet[]>;
  readRows(
    sheet: ExcelSheet,
    offset: number,
    limit: number,
  ): Promise<{ columns: ExcelColumn[]; rows: string[][] }>;
  runSelect(
    sql: string,
    allowedTables: string[],
  ): Promise<{ columns: string[]; rows: string[][] }>;
  sheetDdl(sheets: ExcelSheet[]): string[];
  /** Drops every generated data table and sheet row of the document. */
  purgeDocument(trx: Trx, documentId: number): Promise<void>;
}

/** Rebuilds an older version's index before switching current back to it. */
export interface VersionRestorer {
  restore(input: { versionId: number; actorId: number }): Promise<void>;
}

export interface DocumentServiceDeps {
  db: Db;
  repository: DocumentRepository;
  storage: ObjectStoragePort;
  outbox: OutboxWriter;
  pipelineStarter: PipelineStarter;
  /** Present on deployments that accept Excel uploads; purge needs it to drop data tables. */
  excel?: ExcelTableRepository;
  /** Namespace plugin gate; excel uploads need `document.excel`, text needs `source.file`. */
  gate?: NamespacePluginGate;
  /** Rebuilds a superseded version before switching current to it. */
  versionRestorer?: VersionRestorer;
  now?: () => Date;
}

export interface QaPairListFilter {
  offset: number;
  limit: number;
  q?: string;
}

export interface QaPairRepository {
  list(orgId: number, namespaceId: number, filter: QaPairListFilter): Promise<{ items: QaPair[]; total: number }>;
  listMainQuestions(orgId: number, namespaceId: number): Promise<string[]>;
  children(orgId: number, parentIds: number[]): Promise<QaPair[]>;
  findByPublicId(orgId: number, publicId: string): Promise<QaPair | undefined>;
  create(trx: Trx, input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    parentId: number | null;
    question: string;
    answer: string;
    sourceFrom: string;
    sourceDocumentPublicId?: string | null | undefined;
    sourceSheetPublicId?: string | null | undefined;
    sourceRow?: number | null | undefined;
    createdBy: number;
  }): Promise<QaPair>;
  update(trx: Trx, input: {
    id: number;
    question?: string;
    answer?: string;
    status?: QaPair["status"];
  }): Promise<QaPair>;
  delete(trx: Trx, id: number): Promise<void>;
  setEnabled(input: {
    orgId: number;
    publicIds: string[];
    enabled: boolean;
  }): Promise<number>;
}

export interface QaPairServiceDeps {
  db: Db;
  repository: QaPairRepository;
  now?: () => Date;
}

export interface ListGroupsInput {
  orgId: number;
  namespaceId: number;
  name?: string;
  limit: number;
  offset: number;
}

export interface ListTagsInput {
  orgId: number;
  namespaceId: number;
  name?: string;
  groupId?: number;
  limit: number;
  offset: number;
}

export interface TagRepository {
  listGroups(input: ListGroupsInput): Promise<TagGroup[]>;
  listActiveGroups(orgId: number, namespaceId: number, trx?: Trx): Promise<TagGroup[]>;
  countGroups(orgId: number, namespaceId: number, name?: string): Promise<number>;
  findGroup(orgId: number, namespaceId: number, publicId: string): Promise<TagGroup | undefined>;
  createGroup(
    orgId: number,
    namespaceId: number,
    createdBy: number,
    name: string,
  ): Promise<TagGroup>;
  createGroupIn(
    trx: Trx,
    orgId: number,
    namespaceId: number,
    createdBy: number,
    name: string,
  ): Promise<TagGroup>;
  renameGroup(
    orgId: number,
    namespaceId: number,
    id: number,
    name: string,
  ): Promise<boolean>;
  deleteGroup(orgId: number, namespaceId: number, id: number): Promise<boolean>;
  listTags(input: ListTagsInput): Promise<TagWithGroup[]>;
  listActiveTags(orgId: number, namespaceId: number, trx?: Trx): Promise<Tag[]>;
  countTags(
    orgId: number,
    namespaceId: number,
    name?: string,
    groupId?: number,
  ): Promise<number>;
  findTag(orgId: number, namespaceId: number, publicId: string): Promise<Tag | undefined>;
  createTag(
    orgId: number,
    namespaceId: number,
    createdBy: number,
    groupId: number,
    name: string,
  ): Promise<Tag>;
  createTagIn(
    trx: Trx,
    orgId: number,
    namespaceId: number,
    createdBy: number,
    groupId: number,
    name: string,
  ): Promise<Tag>;
  updateTag(
    orgId: number,
    namespaceId: number,
    id: number,
    patch: { name: string; groupId: number },
  ): Promise<boolean>;
  deleteTag(orgId: number, namespaceId: number, id: number): Promise<boolean>;
  tree(orgId: number, namespaceId: number): Promise<TagTreeNode[]>;
  resolveTagIds(
    orgId: number,
    namespaceId: number,
    publicIds: string[],
  ): Promise<Tag[]>;
  tagsOfDocuments(
    orgId: number,
    documentIds: number[],
  ): Promise<Map<number, Tag[]>>;
  replaceDocumentTags(
    trx: Trx,
    orgId: number,
    namespaceId: number,
    documentId: number,
    tagIds: number[],
  ): Promise<void>;
}

export interface UploadInsert {
  publicId: string;
  orgId: number;
  namespaceId: number;
  kind: UploadKind;
  purpose: string;
  filename: string;
  mimeType: string;
  size: number;
  contentHash: string;
  storageUri: string;
  createdBy: number;
}

export interface UploadRepository {
  insert(trx: Trx, input: UploadInsert): Promise<UploadRecord>;
  findByPublicId(publicId: string): Promise<UploadRecord | undefined>;
  getByPublicId(orgId: number, publicId: string): Promise<UploadRecord | undefined>;
  markDeleted(trx: Trx, id: number, actorId: number): Promise<void>;
}
