import type { LoginWay } from "../domain/auth.js";
import type { SubjectType } from "../domain/identity.js";
import type { SysRole } from "../domain/organization.js";

export interface UserDto {
  id: string;
  email: string | null;
  phone: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  bio: string | null;
  passwordChanged: boolean;
}

export interface OrgDto {
  id: string;
  name: string;
}

export interface UinDto {
  id: string;
  orgId: string | null;
  name: string;
  subjectType: SubjectType;
  issuer: string;
  /** Employee role inside the org; legacy pages gate admin menus on it. */
  role: SysRole;
  lastLoginAt: Date | null;
}

/** Current caller as returned by `GET /v3/auth/me`; spaces are composed by the route layer. */
export interface ApiKeyDto {
  id: string;
  name: string;
  keyPrefix: string;
  status: string;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface Whoami {
  user: UserDto;
  org: OrgDto;
  uin: UinDto;
  roles: string[];
}

export type LoginResult =
  | {
      status: "success";
      token: string;
      refreshToken: string;
      user: UserDto;
      uin: UinDto;
      org: OrgDto;
    }
  | {
      status: "choose_uin";
      userId: string;
      refreshToken: string;
      uins: UinDto[];
    }
  | { status: "register"; registerToken: string }
  | { status: "not_registered" };

export interface PasswordLoginInput {
  username: string;
  password: string;
  domainName?: string;
}

/** Email and phone code logins share one shape; each method uses its own field. */
export interface CodeLoginInput {
  email?: string;
  phone?: string;
  code: string;
  domainName?: string;
}

export type CodeChannel = "email" | "phone";

export interface SendResetCodeInput {
  channel: CodeChannel;
  identifier: string;
  domainName?: string;
}

export interface ResetPasswordInput {
  channel: CodeChannel;
  identifier: string;
  code: string;
  newPassword: string;
  domainName?: string;
}

export interface RegisterInput {
  email: string;
  password: string;
  name?: string;
  domainName?: string;
}

export interface RegisterOAuthInput {
  registerToken: string;
  identify: string;
  name: string;
  domainName?: string;
}

export interface ChooseUinInput {
  userId: string;
  refreshToken: string;
  uinPublicId: string;
  loginWay?: LoginWay;
}

export interface ChangePasswordInput {
  oldPassword: string;
  newPassword: string;
}

/** Pre-login flow: the client still holds the refresh token, not a JWT. */
export interface ChangePasswordByRefreshInput extends ChangePasswordInput {
  userId: string;
  refreshToken: string;
}

export interface MemberDto {
  id: string;
  userId: string;
  email: string | null;
  phone: string | null;
  name: string | null;
  avatarUrl: string | null;
  bio: string | null;
  sysRole: SysRole;
  status: string;
  departmentIds: string[];
}

export interface MemberFilter {
  status?: string;
  department?: string;
  cursor?: string;
  limit?: number;
}

export interface MemberCreateInput {
  email?: string;
  phone?: string;
  name: string;
  password: string;
  sysRole?: SysRole;
  departmentIds?: string[];
}

export interface MemberUpdateInput {
  name?: string;
  avatarUrl?: string;
  bio?: string;
  phone?: string;
  sysRole?: SysRole;
  departmentIds?: string[];
}

export interface DepartmentDto {
  id: string;
  name: string;
  parentId: string | null;
  sort: number;
}

export interface DepartmentNode extends DepartmentDto {
  children: DepartmentNode[];
}

export interface DepartmentCreateInput {
  name: string;
  parentId?: string | null;
  sort?: number;
}

export interface DepartmentUpdateInput {
  name?: string;
  parentId?: string | null;
  sort?: number;
}

export interface PublicLoginSettings {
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

export interface LoginSettingDto extends PublicLoginSettings {
  id: string;
  domainName: string;
  path: string | null;
  env: string | null;
  issuer: string;
  status: string;
  hasWechatWebSecret: boolean;
  hasWechatComSecret: boolean;
  hasGithubClientSecret: boolean;
  hasWechatToken: boolean;
  hasWechatAesKey: boolean;
}

export interface LoginSettingInput {
  domainName?: string;
  path?: string | null;
  env?: string | null;
  isEnableWechat?: boolean;
  isEnableWechatcom?: boolean;
  isEnablePhone?: boolean;
  isEnableEmail?: boolean;
  isEnablePassword?: boolean;
  title?: string | null;
  imageUrl?: string | null;
  appId?: string | null;
  appIdCom?: string | null;
  agentId?: string | null;
  allowRegister?: boolean;
  issuer?: string;
  loginUrl?: string | null;
  githubClientId?: string | null;
  wechatWebSecret?: string;
  wechatComSecret?: string;
  githubClientSecret?: string;
  wechatToken?: string;
  wechatAesKey?: string;
}

export interface JwtSettingDto {
  issuer: string;
  expireSeconds: number;
  audience: "user";
  status: string;
}

export interface JwtSettingInput {
  issuer: string;
  secret?: string;
  expireSeconds: number;
  audience?: "user";
  status?: string;
}

export interface IntegrationSettingDto {
  kind: string;
  config: Record<string, unknown>;
  status: string;
}
