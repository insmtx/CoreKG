export { ERROR_STATUS, statusOf } from "./errors.js";
export type { ApiError, ErrorCode } from "./errors.js";
export type { CursorPage, CursorQuery } from "./pagination.js";
export type { PublicId } from "./api/index.js";
export {
  namespaceCreateSchema,
  namespaceListResponseSchema,
  namespaceResponseSchema,
  namespaceUpdateSchema,
} from "./api/namespaces.js";
export type {
  NamespaceCreateRequest,
  NamespaceListResponse,
  NamespaceResponse,
  NamespaceUpdateRequest,
} from "./api/namespaces.js";
export {
  namespacePluginListResponseSchema,
  namespacePluginResponseSchema,
  namespacePluginUpdateSchema,
  pluginKindSchema,
} from "./api/plugins.js";
export type { NamespacePluginResponse } from "./api/plugins.js";
export {
  databaseConnectionCreateSchema,
  databaseConnectionResponseSchema,
  databaseConnectionTestResponseSchema,
  databaseConnectionUpdateSchema,
  databaseQueryResponseSchema,
  databaseTableSchema,
} from "./api/database-connections.js";
export type { DatabaseConnectionResponse } from "./api/database-connections.js";
export type { EvidenceResponse } from "./api/evidence.js";
export type {
  EmbeddingDatum,
  EmbeddingRequest,
  EmbeddingResponse,
  RerankRequest,
  RerankResponse,
  RerankResult,
} from "./api/embeddings.js";
export type {
  EntityListQuery,
  EntityListResponse,
  EntityResponse,
  KnowledgeStatusDto,
} from "./api/entity.js";
export type { FactListQuery, FactListResponse, FactResponse, FactValueDto } from "./api/fact.js";
export {
  lexiconCreateSchema,
  lexiconUpdateSchema,
} from "./api/lexicon.js";
export {
  documentTagsSchema,
  tagCreateSchema,
  tagGroupCreateSchema,
} from "./api/tags.js";
export type {
  DocumentTagsRequest,
  DocumentTagsResponse,
  TagCreateRequest,
  TagGroupCreateRequest,
  TagGroupListResponse,
  TagGroupResponse,
  TagListResponse,
  TagResponse,
  TagTreeGroupResponse,
  TagTreeResponse,
} from "./api/tags.js";
export type {
  LexiconChildResponse,
  LexiconCreateRequest,
  LexiconEntryResponse,
  LexiconListResponse,
  LexiconUpdateRequest,
} from "./api/lexicon.js";
export type {
  GraphDirection,
  GraphQueryRequest,
  GraphQueryResponse,
  GraphRelationDto,
} from "./api/graph.js";
export type {
  ExcelAskRequest,
  ExcelAskResponse,
  ExcelColumnResponse,
  ExcelRowsResponse,
  ExcelSheetListResponse,
  ExcelSheetResponse,
} from "./api/excel.js";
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
} from "./api/sources.js";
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
} from "./api/documents.js";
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
} from "./api/auth.js";
export {
  chatAskSchema,
  chatCompletionSchema,
  chatFeedbackSchema,
  chatModeSchema,
  chatProjectCreateSchema,
  chatProjectPatchSchema,
  chatSessionCreateSchema,
  chatSessionMoveSchema,
  chatSessionPatchSchema,
} from "./api/chat.js";
export type {
  ChatAskRequest,
  ChatAskResponse,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatFavoriteListResponse,
  ChatFeedbackRequest,
  ChatFeedbackResponse,
  ChatMessageListResponse,
  ChatProjectListResponse,
  ChatProjectResponse,
  ChatSessionListResponse,
  ChatSessionPatchRequest,
  ChatMessageResponse,
  ChatReferenceResponse,
  ChatSessionCreateRequest,
  ChatSessionResponse,
} from "./api/chat.js";
export {
  contextResolveSchema,
  contextTaskSchema,
} from "./api/context.js";
export type {
  ContextEvidenceResponse,
  ContextItemResponse,
  ContextResolveRequest,
  ContextResolveResponse,
} from "./api/context.js";
export {
  retrievalQuerySchema,
  internalRetrievalQuerySchema,
} from "./api/retrieval.js";
export type {
  InternalRetrievalItemResponse,
  InternalRetrievalQueryRequest,
  InternalRetrievalQueryResponse,
  RetrievalDegradationName,
  RetrievalEvidenceResponse,
  RetrievalItemResponse,
  RetrievalQueryRequest,
  RetrievalQueryResponse,
  RetrievalScores,
} from "./api/retrieval.js";
export {
  EVENT_TYPES,
  eventEnvelopeSchema,
  eventRegistry,
  eventSamples,
  internalIdSchema,
  parseEvent,
} from "./events/index.js";
export type { EventEnvelope, EventType } from "./events/index.js";
export {
  IR_BLOCK_TYPES,
  IR_VERSION,
  documentIrSchema,
  irBlockSchema,
} from "./ir/document-ir.js";
export type { DocumentIr, IrBlock, IrBlockType } from "./ir/document-ir.js";
