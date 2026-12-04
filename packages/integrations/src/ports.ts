/**
 * Provider contracts. Kept structurally identical to the ports declared in
 * `@corekg/tenancy` so the backend can inject these adapters without the
 * integrations package importing the module (boundaries forbid it).
 */

export interface AliyunSmsConfig {
  accessKeyId: string;
  accessKeySecret: string;
  regionId: string;
  signName: string;
  templateCode: string;
}

export interface SmtpConfig {
  addr: string;
  username: string;
  password: string;
  nickname: string;
  from: string;
}

export interface OAuthProviderConfig {
  appId?: string;
  appSecret?: string;
  clientId?: string;
  clientSecret?: string;
  agentId?: string;
}

export interface OAuthProfile {
  provider: string;
  externalId: string;
  unionId?: string;
  displayName?: string;
  avatarUrl?: string;
  email?: string;
}

export interface SmsSender {
  sendVerifyCode(input: { phone: string; code: string; config: AliyunSmsConfig }): Promise<void>;
}

export interface EmailSender {
  sendVerifyCode(input: { email: string; code: string; config: SmtpConfig }): Promise<void>;
}

export interface OAuthProvider {
  buildAuthorizeUrl(input: {
    state: string;
    redirectUri: string;
    config: OAuthProviderConfig;
  }): string;
  exchangeCode(input: {
    code: string;
    redirectUri: string;
    config: OAuthProviderConfig;
  }): Promise<OAuthProfile>;
}

export interface MailOptions {
  from: string;
  to: string;
  subject: string;
  text: string;
}

export type Mailer = (options: MailOptions) => Promise<void>;
