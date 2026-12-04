/** Wire shapes shared by the web client and the tenancy HTTP routes. */

export interface UserSummary {
  id: string;
  email: string | null;
  phone: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface UinSummary {
  id: string;
  name: string;
  subjectType: string;
  issuer: string;
  orgId: string | null;
}

export interface OrgSummary {
  id: string;
  name: string;
}

export interface LoginSuccess {
  login_status: "success";
  jwt_token: string;
  refresh_token: string;
  user_id: string;
  user_info: UserSummary;
  uin: UinSummary;
  org: OrgSummary;
}

export interface LoginChooseUin {
  login_status: "choose_uin";
  user_id: string;
  refresh_token: string;
  uins: UinSummary[];
}

export interface LoginRegister {
  login_status: "register";
  register_token: string;
}

export interface LoginNotRegistered {
  login_status: "not_registered";
}

export type LoginResponse =
  | LoginSuccess
  | LoginChooseUin
  | LoginRegister
  | LoginNotRegistered;

export interface PasswordLoginRequest {
  username: string;
  password: string;
  domain_name?: string;
}

export interface CodeLoginRequest {
  email?: string;
  phone?: string;
  code: string;
  domain_name?: string;
}

export interface ChooseUinRequest {
  user_id: string;
  refresh_token: string;
  uin_id: string;
  login_way?: number;
}

export interface SwitchRequest {
  uin_id: string;
  login_way?: number;
}

export interface MeResponse {
  user: UserSummary;
  org: OrgSummary;
  uin: UinSummary;
  roles: string[];
}

export interface PublicLoginSettingsResponse {
  isEnableWechat: boolean;
  isEnableWechatcom: boolean;
  isEnablePhone: boolean;
  isEnableEmail: boolean;
  isEnablePassword: boolean;
  title: string | null;
  imageUrl: string | null;
  appId: string | null;
  appIdCom: string | null;
  agentId: string | null;
  allowRegister: boolean;
  loginUrl: string | null;
  githubClientId: string | null;
}

export interface TokenResponse {
  jwt_token: string;
}

export interface StatusResponse {
  status: string;
}

export interface BootstrapStatusResponse {
  initialized: boolean;
  login_url: string | null;
}

export interface BootstrapRequest {
  org_name: string;
  admin_email: string;
  admin_password: string;
  admin_name?: string;
  domain_name?: string;
}

export interface MemberResponse {
  id: string;
  userId: string;
  email: string | null;
  phone: string | null;
  name: string | null;
  avatarUrl: string | null;
  bio: string | null;
  sysRole: string;
  status: string;
  departmentIds: string[];
}

export interface CursorPageResponse<T> {
  items: T[];
  nextCursor: string | null;
}

export interface DepartmentResponse {
  id: string;
  name: string;
  parentId: string | null;
  sort: number;
}

export interface DepartmentNodeResponse extends DepartmentResponse {
  children: DepartmentNodeResponse[];
}
