/** Public id is the only identifier that crosses the API boundary. */
export type PublicId = string;

export type { ApiError } from "../errors.js";
export type { CursorPage, CursorQuery } from "../pagination.js";
export {
  namespaceCreateSchema,
  namespaceListResponseSchema,
  namespaceResponseSchema,
  namespaceUpdateSchema,
} from "./namespaces.js";
export {
  namespacePluginListResponseSchema,
  namespacePluginResponseSchema,
  namespacePluginUpdateSchema,
  pluginKindSchema,
} from "./plugins.js";
export type { NamespacePluginResponse } from "./plugins.js";
export {
  databaseConnectionCreateSchema,
  databaseConnectionResponseSchema,
  databaseConnectionTestResponseSchema,
  databaseConnectionUpdateSchema,
  databaseQueryResponseSchema,
  databaseTableSchema,
} from "./database-connections.js";
export type { DatabaseConnectionResponse } from "./database-connections.js";
export type {
  NamespaceCreateRequest,
  NamespaceListResponse,
  NamespaceResponse,
  NamespaceUpdateRequest,
} from "./namespaces.js";
export type {
  BootstrapRequest,
  BootstrapStatusResponse,
  ChooseUinRequest,
  CodeLoginRequest,
  CursorPageResponse,
  DepartmentNodeResponse,
  DepartmentResponse,
  LoginChooseUin,
  LoginNotRegistered,
  LoginRegister,
  LoginResponse,
  LoginSuccess,
  MemberResponse,
  MeResponse,
  OrgSummary,
  PasswordLoginRequest,
  PublicLoginSettingsResponse,
  StatusResponse,
  SwitchRequest,
  TokenResponse,
  UinSummary,
  UserSummary,
} from "./auth.js";
export type {
  EmbeddingDatum,
  EmbeddingRequest,
  EmbeddingResponse,
  RerankRequest,
  RerankResponse,
  RerankResult,
} from "./embeddings.js";
export type {
  EntityListQuery,
  EntityListResponse,
  EntityResponse,
  KnowledgeStatusDto,
} from "./entity.js";
export type { FactListQuery, FactListResponse, FactResponse, FactValueDto } from "./fact.js";
export type {
  GraphDirection,
  GraphQueryRequest,
  GraphQueryResponse,
  GraphRelationDto,
} from "./graph.js";
export type {
  ContentKind,
  DocumentDetailResponse,
  DocumentListResponse,
  DocumentResponse,
  DocumentStatus,
  DocumentTreeItemResponse,
  DocumentTreeResponse,
  DocumentUploadResponse,
  DocumentVersionResponse,
  IndexStatus,
  ParseStatus,
  PreviewUrlResponse,
  VersionStatus,
} from "./documents.js";
export type {
  ExcelAskRequest,
  ExcelAskResponse,
  ExcelColumnResponse,
  ExcelRowsResponse,
  ExcelSheetListResponse,
  ExcelSheetResponse,
} from "./excel.js";
export type {
  CreateSourceRequest,
  DbRowsResponse,
  DbTableListResponse,
  DbTableResponse,
  SourceListResponse,
  SourceResponse,
  SourceStatus,
  SourceType,
  SyncMode,
  SyncRecordResponse,
  SyncResult,
  SyncStartResponse,
  UpdateSourceRequest,
} from "./sources.js";
