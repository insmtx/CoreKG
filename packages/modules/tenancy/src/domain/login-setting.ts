import type { Id } from "@corekg/shared";

export interface LoginSetting {
  id: Id;
  publicId: string;
  domainName: string;
  path: string | null;
  env: string | null;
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
  issuer: string;
  authKey: string | null;
  loginUrl: string | null;
  githubClientId: string | null;
  /** Provider secrets. Never returned by the public API. */
  config: Record<string, unknown>;
  status: string;
}

export interface JwtSetting {
  id: Id;
  issuer: string;
  secret: string;
  expireSeconds: number;
  audience: "user";
  status: string;
}

export type IntegrationKind = "smtp" | "aliyun_sms";

export interface IntegrationSetting {
  id: Id;
  kind: IntegrationKind;
  config: Record<string, unknown>;
  status: string;
}
