import { createHash } from "node:crypto";
import type { Id } from "@corekg/shared";
import type { SysRole } from "./organization.js";

/** Numeric login ways kept identical to legacy values so existing gateways decode them. */
export type LoginWay = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 100;

export const LOGIN_WAY = {
  unknown: 0,
  email: 1,
  phone: 2,
  wechatWeb: 3,
  wechatMp: 4,
  wechatMini: 5,
  github: 6,
  workWechat: 7,
  password: 8,
  opo: 100,
} as const satisfies Record<string, LoginWay>;

/** Legacy-compatible claims. `c` is the internal UIN id, not a public id. */
export interface JwtClaims {
  c: number;
  t: number;
  e: number;
  i: string;
  a: "user";
  l: LoginWay;
  iat: number;
  exp: number;
}

/** Authenticated caller, resolved from a JWT or an API key. */
export interface Principal {
  kind: "user" | "api_key";
  userId: Id;
  orgId: Id;
  uinId: Id;
  employeeId: Id;
  sysRole?: SysRole;
  apiKeyId?: Id;
  /** Public ids for logs and traces; internal numeric ids stay in the domain. */
  orgPublicId?: string;
  userPublicId?: string;
}

/** Plaintext tokens exist only at creation time; the database stores this hash. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function apiKeyPrefix(plaintext: string): string {
  return plaintext.slice(0, 8);
}

export interface ApiKey {
  id: Id;
  publicId: string;
  orgId: Id;
  uinId: Id | null;
  name: string;
  keyPrefix: string;
  /** Stored hash; never leaves the repository. */
  keyHash: string;
  status: string;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface PendingRegistration {
  id: Id;
  provider: string;
  profile: unknown;
  issuer: string;
}

export interface OAuthState {
  id: Id;
  provider: string;
  domainName: string | null;
  redirectUri: string;
}

export interface CliSession {
  id: Id;
  userCode: string;
  userId: Id | null;
  status: string;
  apiKeyId: Id | null;
  expiresAt: Date;
}

