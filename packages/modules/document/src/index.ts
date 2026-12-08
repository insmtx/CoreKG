export { createDocumentModule } from "./module.js";
export type { DocumentModuleDeps } from "./module.js";
export { DocumentService } from "./application/document-service.js";
export { PublishService } from "./application/publish-service.js";
export type { PublishServiceDeps } from "./application/publish-service.js";
export {
  createDocumentPublishHandler,
  documentPublishManifest,
} from "./plugins/publish-plugin.js";
export type { DocumentPublishDeps } from "./plugins/publish-plugin.js";
export { QaPairService } from "./application/qa-pair-service.js";
export type { QaPairInput, QaPairPatch } from "./application/qa-pair-service.js";
export { PostgresDocumentRepository } from "./infrastructure/postgres-document.repository.js";
export { PostgresQaPairRepository } from "./infrastructure/postgres-qa-pair.repository.js";
export { TagService } from "./application/tag-service.js";
export { UploadService } from "./application/upload-service.js";
export type { CreateUploadInput, UploadServiceDeps } from "./application/upload-service.js";
export type { UploadKind, UploadRecord } from "./domain/upload.js";
export { registerUploadRoutes } from "./interfaces/upload.routes.js";
export type { UploadRouteDeps } from "./interfaces/upload.routes.js";
export { registerAclRoutes } from "./interfaces/acl.routes.js";
export type {
  AclRouteDeps,
  MemberDirectoryLike,
  ResourceAclAdminLike,
  ResourceAclDto,
  ResourceAclView,
} from "./interfaces/acl.routes.js";
export { PostgresTagRepository } from "./infrastructure/postgres-tag.repository.js";
export type { Tag, TagGroup, TagTreeNode, TagWithGroup } from "./domain/tag.js";
export { registerTagRoutes } from "./interfaces/tag.routes.js";
export type { TagRouteDeps } from "./interfaces/tag.routes.js";
export type { QaPair, QaPairStatus, QaPairWithChildren } from "./domain/qa-pair.js";
export {
  canMarkParsed,
  canSwitchCurrent,
  isPurgeable,
  nextVersionNo,
  storageKeyOf,
} from "./domain/document.js";
export type {
  ContentKind,
  Document,
  DocumentNode,
  DocumentStatus,
  DocumentVersion,
  IndexStatus,
  ParseStatus,
  VersionStatus,
} from "./domain/document.js";
export type {
  CreateDocumentInput,
  CreateDocumentResult,
  DocumentRepository,
  DocumentServiceDeps,
  DocumentTreeNode,
  ListDocumentsFilter,
  ParseEnqueuer,
  PipelineStarter,
  StepVersionLookup,
  VersionPublisher,
  QaPairListFilter,
  QaPairRepository,
  ListGroupsInput,
  ListTagsInput,
  QaPairServiceDeps,
  TagRepository,
  VersionUpload,
} from "./application/ports.js";
export type {
  AuthorizerLike,
  DocumentAuthenticator,
  DocumentPrincipal,
  DocumentRouteDeps,
  SpaceDirectoryLike,
} from "./interfaces/document.routes.js";
export { createDocumentIngest } from "./document-ingest.js";
export type { DocumentIngest, IngestResult } from "./document-ingest.js";
export { PostgresExcelRepository } from "./infrastructure/postgres-excel.repository.js";
export {
  EXCEL_DATA_TABLE_PREFIX,
  MAX_EXCEL_CELLS,
  MAX_EXCEL_ROWS_PER_PAGE,
  MAX_EXCEL_SHEETS,
  buildExcelColumns,
  excelColumnName,
  excelDataTableName,
  excelLimitError,
  isExcelDataTableName,
  readOnlySelectError,
} from "./domain/excel.js";
export type {
  ExcelColumn,
  ExcelSheet,
  ExcelSheetInput,
} from "./domain/excel.js";
export { createExcelImporter } from "./excel-import.js";
export type { ExcelImporter } from "./excel-import.js";
export { createExcelQueryPort } from "./excel-query.js";
export type { ExcelQueryPort } from "./excel-query.js";
export type { ExcelRouteDeps } from "./interfaces/excel.routes.js";
export {
  registerPassagesRoutes,
  type PassageListItem,
  type PassageListPort,
  type PassagesRouteDeps,
} from "./interfaces/passages.routes.js";
