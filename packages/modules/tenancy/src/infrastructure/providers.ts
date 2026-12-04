import {
  createAliyunSmsSender,
  createGithubOAuthProvider,
  createSmtpEmailSender,
  createWechatOAuthProvider,
} from "@corekg/integrations";
import type { EmailSender, OAuthProvider, SmsSender } from "../application/external-ports.js";

/** Single wiring point for outbound providers; tests replace the services instead. */
export function createAuthProviders(): {
  sms: SmsSender;
  email: EmailSender;
  oauth: Partial<Record<string, OAuthProvider>>;
} {
  return {
    sms: createAliyunSmsSender(),
    email: createSmtpEmailSender(),
    oauth: {
      wechat_web: createWechatOAuthProvider("wechat_web"),
      wechat_mp: createWechatOAuthProvider("wechat_mp"),
      work_wechat: createWechatOAuthProvider("work_wechat"),
      github: createGithubOAuthProvider(),
    },
  };
}
