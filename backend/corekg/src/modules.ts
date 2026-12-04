import type { ModuleDefinition } from "@corekg/framework";
import {
  createAliyunSmsSender,
  createGithubOAuthProvider,
  createSmtpEmailSender,
  createWechatOAuthProvider,
} from "@corekg/integrations";
import { createPermissionModule } from "@corekg/permission";
import { createTenancyModule } from "@corekg/tenancy";

// 业务模块在 packages/modules 落地后登记到这里，由 bootstrap 装配。
// 外部 provider 在 backend 注入，模块本身不依赖 integrations。
export const modules: readonly ModuleDefinition[] = [
  createTenancyModule({
    sms: createAliyunSmsSender(),
    email: createSmtpEmailSender(),
    oauth: {
      wechat_web: createWechatOAuthProvider("wechat_web"),
      wechat_mp: createWechatOAuthProvider("wechat_mp"),
      work_wechat: createWechatOAuthProvider("work_wechat"),
      github: createGithubOAuthProvider(),
    },
  }),
  createPermissionModule(),
];
