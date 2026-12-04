import type { ModuleDefinition } from "@corekg/framework";
import { createDocumentModule } from "@corekg/document";
import { createEvidenceModule } from "@corekg/evidence";
import { createParseEnqueuer, createProcessingModule } from "@corekg/processing";
import {
  createAliyunSmsSender,
  createGithubOAuthProvider,
  createObjectStorage,
  createSourceConnectors,
  createSmtpEmailSender,
  createWechatOAuthProvider,
  OpenAiCompatibleDriver,
} from "@corekg/integrations";
import { createModelGatewayModule } from "@corekg/model-gateway";
import { createSourceModule } from "@corekg/source";
import {
  createAuthorizer,
  createPermissionModule,
  createPermissionService,
} from "@corekg/permission";
import {
  createSpaceDirectory,
  createTenancyAuthenticator,
  createTenancyModule,
} from "@corekg/tenancy";
import { createRuntimeModule } from "./runtime.js";

// 业务模块在 packages/modules 落地后登记到这里，由 bootstrap 装配。
// 外部 provider 在 backend 注入，模块本身不依赖 integrations。
const storage = createObjectStorage();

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
  createEvidenceModule(),
  createProcessingModule({ storage }),
  createSourceModule({
    connectors: createSourceConnectors(),
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
  }),
  createDocumentModule({
    storage,
    parseQueue: (db) => createParseEnqueuer(db, { storage }),
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
  }),
  createModelGatewayModule({
    driver: new OpenAiCompatibleDriver(),
    // Built from the same db the module registers with; token auth needs no providers.
    authenticator: (db) => createTenancyAuthenticator(db),
  }),
  createRuntimeModule(),
];
