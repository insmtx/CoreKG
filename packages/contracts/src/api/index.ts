/** Public id is the only identifier that crosses the API boundary. */
export type PublicId = string;

export type { ApiError } from "../errors.js";
export type { CursorPage, CursorQuery } from "../pagination.js";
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
  DbRowsResponse,
  DbTableListResponse,
  DbTableResponse,
  ExcelAskRequest,
  ExcelAskResponse,
  ExcelColumnResponse,
  ExcelRowsResponse,
  ExcelSheetListResponse,
  ExcelSheetResponse,
} from "./excel.js";
