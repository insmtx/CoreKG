import type { Transaction } from "kysely";
import type { Database, Db, ObjectStoragePort, OutboxWriter } from "@corekg/framework";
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
  spaceId: number;
  title: string;
  parentId: number | null;
  /** Set when a source sync creates the document; uploads leave it undefined. */
  sourceId?: number | null;
}

export interface CreateDocumentResult {
  document: Document;
  version: DocumentVersion;
  created: boolean;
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
    spaceId: number;
    sourceId: number | null;
    title: string;
    mimeType: string;
    metadata?: unknown;
  }): Promise<Document>;
  createVersion(trx: Trx, input: {
    publicId: string;
    orgId: number;
    spaceId: number;
    documentId: number;
    versionNo: number;
    contentHash: string;
    size: number;
    mimeType: string;
    storageUri: string;
  }): Promise<DocumentVersion>;
  findDocumentAnyStatus(orgId: number, spaceId: number, publicId: string): Promise<Document | undefined>;
  findDocumentByPublicId(orgId: number, publicId: string): Promise<Document | undefined>;
  findDocumentById(id: number): Promise<Document | undefined>;
  listDocuments(spaceId: number, filter: ListDocumentsFilter): Promise<Document[]>;
  findVersionByHash(documentId: number, contentHash: string): Promise<DocumentVersion | undefined>;
  findVersionByNo(documentId: number, versionNo: number): Promise<DocumentVersion | undefined>;
  findVersionById(id: number): Promise<DocumentVersion | undefined>;
  setIndexStatus(
    versionId: number,
    status: DocumentVersion["indexStatus"],
    error: string,
  ): Promise<void>;
  listVersions(documentId: number): Promise<DocumentVersion[]>;
  setCurrentVersion(trx: Trx, documentId: number, versionId: number): Promise<{ previousVersionId: number | null }>;
  markDeleted(trx: Trx, documentId: number, now: Date): Promise<void>;
  invalidateEvidences(trx: Trx, documentId: number): Promise<number>;
  storageUris(documentId: number): Promise<string[]>;
  purge(trx: Trx, documentId: number): Promise<void>;
  findNodeByName(spaceId: number, parentId: number | null, name: string): Promise<DocumentNode | undefined>;
  findNode(orgId: number, spaceId: number, publicId: string): Promise<DocumentNode | undefined>;
  findNodeByPublicId(orgId: number, publicId: string): Promise<DocumentNode | undefined>;
  findNodeById(id: number): Promise<DocumentNode | undefined>;
  createNode(trx: Trx, input: {
    publicId: string;
    orgId: number;
    spaceId: number;
    documentId: number | null;
    parentId: number | null;
    name: string;
    isDir: boolean;
    sort?: number | undefined;
  }): Promise<DocumentNode>;
  tree(spaceId: number, parentId: number | null): Promise<DocumentTreeNode[]>;
  renameNode(trx: Trx, nodeId: number, name: string): Promise<DocumentNode>;
  moveNode(trx: Trx, nodeId: number, parentId: number | null): Promise<DocumentNode>;
  isDescendant(spaceId: number, nodeId: number, candidateParentId: number): Promise<boolean>;
  deleteNode(trx: Trx, nodeId: number, now: Date): Promise<void>;
}

/** Implemented by the processing module; called after the business transaction commits. */
export interface ParseEnqueuer {
  enqueue(input: {
    orgId: number;
    spaceId: number;
    versionId: number;
    mimeType: string;
    fileName: string;
  }): Promise<unknown>;
}

/** Pluginized ingest pipeline; when wired it replaces the direct parse queue enqueue. */
export interface PipelineStarter {
  start(input: {
    orgId: number;
    spaceId: number;
    documentId: number;
    versionId: number;
    mimeType: string;
    fileName: string;
    contentKind: "text" | "excel";
  }): Promise<void>;
}

/** Resolves the document version a pipeline step runs against (wired by the composition root). */
export interface StepVersionLookup {
  versionForRun(runId: number): Promise<
    { versionId: number; orgId: number; spaceId: number } | undefined
  >;
}

/** Implemented by passage's `publishVersion`, the only emitter of `passage.created`. */
export interface VersionPublisher {
  publish(input: { versionId: number; actorId?: number }): Promise<void>;
}

export interface ExcelVersionRef {
  documentId: number;
  documentVersionId: number;
  orgId: number;
  spaceId: number;
}

/** Excel sheet storage plus the generated read-only table access used by QA. */
export interface ExcelTableRepository {
  importSheets(
    trx: Trx,
    version: ExcelVersionRef,
    sheets: ExcelSheetInput[],
  ): Promise<ExcelSheet[]>;
  listSheets(documentId: number): Promise<ExcelSheet[]>;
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

export interface DocumentServiceDeps {
  db: Db;
  repository: DocumentRepository;
  storage: ObjectStoragePort;
  outbox: OutboxWriter;
  parseQueue: ParseEnqueuer;
  /** Present once the pluginized pipeline is wired; falls back to `parseQueue` when absent. */
  pipelineStarter?: PipelineStarter;
  /** Present on deployments that accept Excel uploads; purge needs it to drop data tables. */
  excel?: ExcelTableRepository;
  now?: () => Date;
}

export interface QaPairListFilter {
  offset: number;
  limit: number;
  q?: string;
}

export interface QaPairRepository {
  list(orgId: number, spaceId: number, filter: QaPairListFilter): Promise<{ items: QaPair[]; total: number }>;
  children(orgId: number, parentIds: number[]): Promise<QaPair[]>;
  findByPublicId(orgId: number, publicId: string): Promise<QaPair | undefined>;
  create(trx: Trx, input: {
    publicId: string;
    orgId: number;
    spaceId: number;
    parentId: number | null;
    question: string;
    answer: string;
    sourceFrom: string;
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
  name?: string;
  limit: number;
  offset: number;
}

export interface ListTagsInput {
  orgId: number;
  name?: string;
  groupId?: number;
  limit: number;
  offset: number;
}

export interface TagRepository {
  listGroups(input: ListGroupsInput): Promise<TagGroup[]>;
  countGroups(orgId: number, name?: string): Promise<number>;
  findGroup(orgId: number, publicId: string): Promise<TagGroup | undefined>;
  createGroup(orgId: number, createdBy: number, name: string): Promise<TagGroup>;
  renameGroup(orgId: number, id: number, name: string): Promise<boolean>;
  deleteGroup(orgId: number, id: number): Promise<boolean>;
  listTags(input: ListTagsInput): Promise<TagWithGroup[]>;
  countTags(orgId: number, name?: string, groupId?: number): Promise<number>;
  findTag(orgId: number, publicId: string): Promise<Tag | undefined>;
  createTag(orgId: number, createdBy: number, groupId: number, name: string): Promise<Tag>;
  updateTag(orgId: number, id: number, patch: { name: string; groupId: number }): Promise<boolean>;
  deleteTag(orgId: number, id: number): Promise<boolean>;
  tree(orgId: number): Promise<TagTreeNode[]>;
  resolveTagIds(orgId: number, publicIds: string[]): Promise<Tag[]>;
  tagsOfDocuments(orgId: number, documentIds: number[]): Promise<Map<number, Tag[]>>;
  replaceDocumentTags(
    trx: Trx,
    orgId: number,
    documentId: number,
    tagIds: number[],
  ): Promise<void>;
}

export interface UploadInsert {
  publicId: string;
  orgId: number;
  spaceId: number;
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
