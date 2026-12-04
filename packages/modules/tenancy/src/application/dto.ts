import type { LoginWay } from "../domain/auth.js";
import type { SubjectType } from "../domain/identity.js";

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
