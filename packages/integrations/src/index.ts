export { createSmtpEmailSender } from "./email/smtp-email.js";
export { createGithubOAuthProvider } from "./oauth/github.js";
export { createWechatOAuthProvider } from "./oauth/wechat.js";
export type { WechatWay } from "./oauth/wechat.js";
export { createAliyunSmsSender } from "./sms/aliyun-sms.js";
export type {
  AliyunSmsConfig,
  EmailSender,
  MailOptions,
  Mailer,
  OAuthProfile,
  OAuthProvider,
  OAuthProviderConfig,
  SmsSender,
  SmtpConfig,
} from "./ports.js";
