import { AppError, createPluginRegistry, type Db, type ModuleDefinition } from "@corekg/framework";
import {
  createContextModule,
  createModelChatPort,
  type ContextService,
  type ExcelQaService,
} from "@corekg/context";
import { createChatModule, type ChatService } from "@corekg/chat";
import {
  createDocumentModule,
  createExcelQueryPort,
  createDocumentIngest,
  documentPublishManifest,
  type DocumentService,
} from "@corekg/document";
import { createGatewayModule } from "@corekg/gateway";
import {
  createEvidenceModule,
  createPassageEvidenceLookup,
  createPassageEvidenceWriter,
} from "@corekg/evidence";
import { createPassageList, createPassageModule, passageIndexManifest } from "@corekg/passage";
import { createPipelineModule, type ProfileService } from "@corekg/pipeline";
import { createRetrievalModule } from "@corekg/retrieval";
import type { RetrievalService } from "@corekg/retrieval";
import { createParseEnqueuer, createProcessingModule, parserRouterManifest } from "@corekg/processing";
import {
  createAliyunSmsSender,
  createGithubOAuthProvider,
  createObjectStorage,
  createSourceConnectors,
  createSmtpEmailSender,
  createWechatOAuthProvider,
  OpenAiCompatibleDriver,
} from "@corekg/integrations";
import {
  createModelGatewayModule,
  type ModelGatewayServices,
} from "@corekg/model-gateway";
import { createSourceModule } from "@corekg/source";
import {
  createAuthorizer,
  createPermissionModule,
  createPermissionService,
  createResourceAclService,
  createRetrievalAcl,
  createSpaceAclService,
} from "@corekg/permission";
import {
  createMemberDirectory,
  createSpaceDirectory,
  createTenancyAuthenticator,
  createTenancyModule,
} from "@corekg/tenancy";
import { createRuntimeModule } from "./runtime.js";
import { createMcpModule } from "./mcp/module.js";
import { createLegacyModule } from "./legacy/module.js";
import { createPipelineStarter } from "./pipeline-starter.js";

// 业务模块在 packages/modules 落地后登记到这里，由 bootstrap 装配。
// 外部 provider 在 backend 注入，模块本身不依赖 integrations。
const storage = createObjectStorage();
// model-gateway registers before context, so the holder is filled by then.
const modelGateway: { services?: ModelGatewayServices } = {};
const retrieval: { service?: RetrievalService } = {};
const contextServices: { context?: ContextService; excel?: ExcelQaService } = {};
const accessServices: { documents?: DocumentService; chat?: ChatService } = {};
// pipeline registers after document, but the starter reads this lazily at upload time.
const pipelineServices: { profile?: ProfileService } = {};
const pipelineEnabled =
  process.env.PIPELINE_ENABLED === "true" || process.env.PIPELINE_ENABLED === "1";
// The API only needs the registry for save-time profile validation; handlers are not wired here.
const pipelinePlugins = createPluginRegistry();
const notWired = { handle: async () => {} };
pipelinePlugins.register(parserRouterManifest, notWired);
pipelinePlugins.register(passageIndexManifest, notWired);
pipelinePlugins.register(documentPublishManifest, notWired);

export const modules: readonly ModuleDefinition[] = [
  createGatewayModule({ authenticator: (db) => createTenancyAuthenticator(db) }),
  createTenancyModule({
    sms: createAliyunSmsSender(),
    email: createSmtpEmailSender(),
    oauth: {
      wechat_web: createWechatOAuthProvider("wechat_web"),
      wechat_mp: createWechatOAuthProvider("wechat_mp"),
      work_wechat: createWechatOAuthProvider("work_wechat"),
      github: createGithubOAuthProvider(),
    },
    spaceAccess: (db) => createSpaceAclService(db),
  }),
  createPermissionModule(),
  createMcpModule({ authenticator: (db) => createTenancyAuthenticator(db) }),
  createEvidenceModule({
    authenticator: (db) => createTenancyAuthenticator(db),
    canReadSpace: (db) => {
      const authorizer = createAuthorizer(createPermissionService(db));
      return async (caller, spaceId) => {
        try {
          await authorizer.require({
            principal: {
              kind: caller.apiKeyId === undefined ? "user" : "api_key",
              userId: caller.userId,
              orgId: caller.orgId,
              apiKeyId: caller.apiKeyId,
            },
            action: "read",
            resourceType: "space",
            resourceId: spaceId,
            spaceId,
          });
          return true;
        } catch (error) {
          if (error instanceof AppError && error.status === 403) return false;
          throw error;
        }
      };
    },
  }),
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
    ...(pipelineEnabled
      ? {
          pipelineStarter: (db: Db) =>
            createPipelineStarter({
              db,
              storage,
              profiles: () => pipelineServices.profile,
            }),
        }
      : {}),
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    passages: (db) => createPassageList(db),
    acl: (db) => createResourceAclService(db),
    members: (db) => createMemberDirectory(db),
    onService: (service) => {
      accessServices.documents = service;
    },
  }),
  createModelGatewayModule({
    driver: new OpenAiCompatibleDriver(),
    // Built from the same db the module registers with; token auth needs no providers.
    authenticator: (db) => createTenancyAuthenticator(db),
    onServices: (services) => {
      modelGateway.services = services;
    },
  }),
  createPassageModule({
    storage,
    documents: (db) =>
      createDocumentIngest({
        db,
        storage,
        parseQueue: createParseEnqueuer(db, { storage }),
      }),
    gateway: () => {
      const services = modelGateway.services;
      if (services === undefined) {
        throw new AppError("internal_error", 500, "model_gateway_not_ready");
      }
      return services.gateway;
    },
    evidence: (db) => createPassageEvidenceWriter(db),
  }),
  createPipelineModule({
    registry: pipelinePlugins,
    authenticator: (db) => createTenancyAuthenticator(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    spaces: (db) => createSpaceDirectory(db),
    onService: (service) => {
      pipelineServices.profile = service;
    },
  }),
  createRetrievalModule({
    gateway: () => {
      const services = modelGateway.services;
      if (services === undefined) {
        throw new AppError("internal_error", 500, "model_gateway_not_ready");
      }
      return services.gateway;
    },
    acl: (db) => createRetrievalAcl(createPermissionService(db)),
    evidence: (db) => createPassageEvidenceLookup(db),
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    onService: (service) => {
      retrieval.service = service;
    },
  }),
  createContextModule({
    gateway: () => {
      const services = modelGateway.services;
      if (services === undefined) {
        throw new AppError("internal_error", 500, "model_gateway_not_ready");
      }
      return createModelChatPort(services.gateway);
    },
    tables: (db) => createExcelQueryPort(db),
    retrieval: () => {
      const service = retrieval.service;
      if (service === undefined) {
        throw new AppError("internal_error", 500, "retrieval_not_ready");
      }
      return service;
    },
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    onServices: (services) => {
      if (services.context !== undefined) {
        contextServices.context = services.context;
      }
      contextServices.excel = services.excel;
    },
  }),
  createChatModule({
    gateway: () => {
      const services = modelGateway.services;
      if (services === undefined) {
        throw new AppError("internal_error", 500, "model_gateway_not_ready");
      }
      return services.gateway;
    },
    context: () => {
      const service = contextServices.context;
      if (service === undefined) {
        throw new AppError("internal_error", 500, "context_not_ready");
      }
      return service;
    },
    excel: (db) => {
      const excel = contextServices.excel;
      if (excel === undefined) {
        throw new AppError("internal_error", 500, "context_not_ready");
      }
      return { tables: createExcelQueryPort(db), service: excel };
    },
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    onService: (service) => {
      accessServices.chat = service;
    },
  }),
  createLegacyModule({
    services: () => ({
      retrieval: retrieval.service,
      documents: accessServices.documents,
      chat: accessServices.chat,
    }),
    authenticator: (db) => createTenancyAuthenticator(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
  }),
  createRuntimeModule(),
];
