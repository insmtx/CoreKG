import {
  AppError,
  createJobsModule,
  createPluginCatalog,
  type Db,
  type ModuleDefinition,
  type TaskPrincipal,
} from "@corekg/framework";
import { createAuditModule } from "@corekg/audit";
import {
  createContextModule,
  createModelChatPort,
  type ContextRetrievalPort,
  type ContextService,
  type ExcelQaService,
} from "@corekg/context";
import {
  CatalogService,
  createCatalogModule,
  PostgresCatalogRepository,
} from "@corekg/catalog";
import {
  chatManifests,
  createChatModule,
  type AgentDirectory,
  type ChatService,
  type GraphChatPort,
} from "@corekg/chat";
import {
  createDocumentModule,
  createExcelQueryPort,
  createDocumentIngest,
  documentManifests,
  type DocumentService,
} from "@corekg/document";
import { createGatewayModule } from "@corekg/gateway";
import {
  createMemoryEmbeddingGateway,
  createMemoryModule,
  type MemoryEnqueuer,
  type MemoryModuleServices,
} from "@corekg/memory";
import {
  createEvidenceModule,
  createPassageEvidenceLookup,
  createPassageEvidenceWriter,
} from "@corekg/evidence";
import {
  createPassageList,
  createPassageModule,
  ElasticsearchPassageSearch,
  excelPublishManifest,
  passageIndexManifest,
  passagePublishManifest,
  type PassageServices,
} from "@corekg/passage";
import {
  createNamespacePluginGate,
  createPluginModule,
  parseAllowedHosts,
  PostgresNamespacePluginRepository,
  type PluginRuntimeStoragePort,
  type PluginServiceDirectory,
  type PluginServiceInvoker,
} from "@corekg/plugin";
import {
  createRetrievalModule,
  elasticsearchRetrieverManifest,
  GraphRetriever,
  retrievalLexiconManifest,
} from "@corekg/retrieval";
import { createQueryModule } from "@corekg/query";
import type { RetrievalItem, RetrievalService } from "@corekg/retrieval";
import { createGraphChatReader, createGraphSearchPort, semanticGraphManifest } from "@corekg/semantic";
import {
  createProcessingModule,
  parserPluginManifests,
  parserRouterManifest,
} from "@corekg/processing";
import {
  createPipelineModule,
  createPipelineRuntime,
  type PipelineRuntime,
} from "@corekg/pipeline";
import {
  createAliyunSmsSender,
  createElasticsearchClient,
  createGithubOAuthProvider,
  createObjectStorage,
  createSourceConnectors,
  createSmtpEmailSender,
  createWechatOAuthProvider,
  createWebTools,
  OpenAiCompatibleDriver,
  resolveElasticsearchConfig,
} from "@corekg/integrations";
import {
  createModelGatewayModule,
  type ModelGatewayServices,
} from "@corekg/model-gateway";
import {
  createSourceModule,
  sourceManifests,
  type NamespaceAccess,
  type SourceModuleServices,
} from "@corekg/source";
import {
  createStorageModule,
  type SensitivityLevel,
  type StorageModuleServices,
} from "@corekg/storage";
import {
  createAuthorizer,
  createChunkAclResolver,
  createGraphReadContextAuthority,
  createPermissionModule,
  createPermissionService,
  createPostgresReadFilter,
  createResourceAclService,
  createRetrievalAcl,
  createSensitivityGate,
  createSpaceAclService,
  type AuthorizedGraphReadContext,
} from "@corekg/permission";
import {
  createMemberDirectory,
  createSpaceDirectory,
  createTenancyAuthenticator,
  createTenancyModule,
  type DepartmentService,
  type TenancyService,
} from "@corekg/tenancy";
import { createRuntimeModule } from "./runtime.js";
import { createApiFacadeModule } from "./api/module.js";
import { createMcpModule } from "./mcp/module.js";
import { createLegacyModule } from "./legacy/module.js";

// 业务模块在 packages/modules 落地后登记到这里，由 bootstrap 装配。
// 外部 provider 在 backend 注入，模块本身不依赖 integrations。
const storage = createObjectStorage();
const elasticsearchConfig = resolveElasticsearchConfig();
const elasticsearchClient = createElasticsearchClient();
const elasticsearchSearch =
  elasticsearchConfig === undefined || elasticsearchClient === undefined
    ? undefined
    : new ElasticsearchPassageSearch({
        client: elasticsearchClient,
        index: elasticsearchConfig.index,
      });
// model-gateway registers before context, so the holder is filled by then.
const modelGateway: { services?: ModelGatewayServices } = {};
// storage registers before plugin, so the plugin runtime holder is filled by then.
const storageServices: { services?: StorageModuleServices } = {};
// Filled by createPluginModule; Plan 4 federated query reads the directory/invoker.
export const pluginServiceHolder: { directory?: PluginServiceDirectory; invoker?: PluginServiceInvoker } = {};

/** Arrow wrappers (not spreads) keep the services' `this` bindings intact. */
function pluginRuntimeStoragePort(services: StorageModuleServices): PluginRuntimeStoragePort {
  return {
    // Rebuilt field-by-field: the port's optional keys tolerate undefined, which
    // strict input types reject (exactOptionalPropertyTypes). Sensitivity was
    // validated by the routes; media_kind is re-checked by the service itself.
    putPluginFile: (principal, input) => services.fileService.putPluginFile(principal, {
      filename: input.filename,
      contentType: input.contentType,
      mediaKind: input.mediaKind,
      body: input.body,
      ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
      ...(input.sensitivity === undefined
        ? {}
        : { sensitivity: input.sensitivity as SensitivityLevel }),
      ...(input.retentionClass === undefined ? {} : { retentionClass: input.retentionClass }),
    }),
    getPluginFile: (principal, publicId) => services.fileService.getPluginFile(principal, publicId),
    listPluginFiles: (principal, filter) => services.fileService.listPluginFiles(principal, filter),
    openPluginFile: (principal, publicId, range) =>
      services.fileService.openPluginFile(principal, publicId, range),
    deletePluginFile: (principal, publicId) => services.fileService.deletePluginFile(principal, publicId),
    getQuota: async (orgId, namespaceId, pluginKey) => {
      const quota = await services.pluginQuotaService.get(orgId, namespaceId, pluginKey);
      return { maxBytes: quota.maxBytes, maxRecords: quota.maxRecords };
    },
    createCollection: (principal, input) => services.pluginCollectionService.createCollection(principal, {
      name: input.name,
      indexed_fields: input.indexed_fields,
      ...(input.quota_records === undefined ? {} : { quota_records: input.quota_records }),
      ...(input.quota_bytes === undefined ? {} : { quota_bytes: input.quota_bytes }),
    }),
    listCollections: (principal) => services.pluginCollectionService.listCollections(principal),
    deleteCollection: (principal, collectionPublicId) =>
      services.pluginCollectionService.deleteCollection(principal, collectionPublicId),
    putRecord: (principal, collectionPublicId, recordPublicId, data) =>
      services.pluginCollectionService.putRecord(principal, collectionPublicId, recordPublicId, data),
    queryRecords: (principal, collectionPublicId, query) =>
      services.pluginCollectionService.queryRecords(principal, collectionPublicId, {
        ...(query.where === undefined ? {} : { where: query.where }),
        limit: query.limit,
        offset: query.offset,
      }),
    deleteRecord: (principal, collectionPublicId, recordPublicId) =>
      services.pluginCollectionService.deleteRecord(principal, collectionPublicId, recordPublicId),
  };
}
const retrieval: { service?: RetrievalService } = {};
const contextServices: { context?: ContextService; excel?: ExcelQaService } = {};
const accessServices: { documents?: DocumentService; chat?: ChatService } = {};
const tenancyServices: { tenancy?: TenancyService; departments?: DepartmentService } = {};
// Filled by createPassageModule; document rollback routes call it lazily.
const passageServicesHolder: { services?: PassageServices } = {};
// Filled by createChatModule; memory/query wiring (later tasks) reads it lazily.
export const agentDirectoryHolder: { directory?: AgentDirectory } = {};
// Filled by createMemoryModule; the chat turn hook reads it lazily (memory
// registers after chat, so the holder may be empty until then).
const memoryEnqueuerHolder: { enqueuer?: MemoryEnqueuer } = {};
// Filled by createMemoryModule; the query internal_memory adapter reads it lazily (R11).
const memoryServices: { services?: MemoryModuleServices } = {};
// Filled by createSourceModule; the query database/olap adapters read it lazily (R10).
const sourceServices: { services?: SourceModuleServices } = {};

function memoryAgentDirectory(): AgentDirectory {
  const directory = agentDirectoryHolder.directory;
  if (directory === undefined) {
    throw new AppError("internal_error", 500, "agent_directory_not_ready");
  }
  return directory;
}

const pipelineCatalog = createPluginCatalog([
  parserRouterManifest,
  ...parserPluginManifests,
  passageIndexManifest,
  passagePublishManifest,
  excelPublishManifest,
  ...sourceManifests,
  ...documentManifests,
  retrievalLexiconManifest,
  elasticsearchRetrieverManifest,
  semanticGraphManifest,
  ...chatManifests,
]);
const pipelineRuntime: { runtime?: PipelineRuntime } = {};
const pipelineRuntimeFor = (db: Db): PipelineRuntime => {
  pipelineRuntime.runtime ??= createPipelineRuntime({
    db,
    catalog: pipelineCatalog,
  });
  return pipelineRuntime.runtime;
};
const pipelineStarter = (db: Db) => pipelineRuntimeFor(db).starter;

function namespaceAccessFor(db: Db): NamespaceAccess {
  const permission = createPermissionService(db);
  const authorizer = createAuthorizer(permission);
  return {
    requireRead: (principal, namespaceId) =>
      authorizer.require({
        principal,
        action: "read",
        resourceType: "space",
        resourceId: namespaceId,
        namespaceId,
      }),
    async listReadableNamespaceIds(principal) {
      if (principal.kind === "api_key") {
        if (principal.apiKeyId === undefined) {
          return [];
        }
        return permission.readableNamespaceIds({
          orgId: principal.orgId,
          subjectType: "api_key",
          subjectId: principal.apiKeyId,
          action: "read",
        });
      }
      return permission.readableNamespaceIds({
        orgId: principal.orgId,
        subjectType: "user",
        subjectId: principal.userId,
        action: "read",
      });
    },
  };
}

function namespaceWriteAuthorizerFor(db: Db) {
  const spaces = createSpaceDirectory(db);
  const authorizer = createAuthorizer(createPermissionService(db));
  return async (principal: TaskPrincipal, publicId: string): Promise<number> => {
    const [resolved] = await spaces.resolve(principal.orgId, [publicId]);
    const namespaceId = resolved as number;
    await authorizer.require({
      principal,
      action: "write",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    return namespaceId;
  };
}

function graphChatPortFor(db: Db): GraphChatPort {
  const authority = createGraphReadContextAuthority({
    readFilter: createPostgresReadFilter(),
    authorize: createAuthorizer(createPermissionService(db)),
  });
  const reader = createGraphChatReader(db, authority);
  return {
    async collect(input) {
      // subject comes from the authenticated principal; api-key callers are
      // authorised as the key itself, so no user id is needed for them.
      const caller =
        input.subject.type === "api_key"
          ? { orgId: input.orgId, userId: 0, uinId: 0, employeeId: 0, apiKeyId: input.subject.id }
          : { orgId: input.orgId, userId: input.subject.id, uinId: 0, employeeId: 0 };
      let ctx: AuthorizedGraphReadContext;
      try {
        ctx = await authority.issue({
          caller,
          namespaceId: input.namespaceId,
          resourceTypes: ["space", "entity", "relation", "fact", "document", "passage", "evidence"],
        });
      } catch (error) {
        if (error instanceof AppError && error.code === "permission_denied") {
          return [];
        }
        throw error;
      }
      return reader.collect({ ctx, question: input.question });
    },
  };
}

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
    onServices: (services) => {
      tenancyServices.tenancy = services.tenancy;
      tenancyServices.departments = services.departments;
    },
  }),
  createPermissionModule(),
  createAuditModule({
    authenticator: (db) => createTenancyAuthenticator(db),
  }),
  createJobsModule({
    authenticator: (db) => createTenancyAuthenticator(db),
    authorizeNamespace: (db: Db) => namespaceWriteAuthorizerFor(db),
  }),
  createMcpModule({ authenticator: (db) => createTenancyAuthenticator(db) }),
  createEvidenceModule({
    authenticator: (db) => createTenancyAuthenticator(db),
    canReadSpace: (db) => {
      const authorizer = createAuthorizer(createPermissionService(db));
      return async (caller, namespaceId) => {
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
            resourceId: namespaceId,
            namespaceId,
          });
          return true;
        } catch (error) {
          if (error instanceof AppError && error.status === 403) return false;
          throw error;
        }
      };
    },
  }),
  createProcessingModule({ storage, parserCatalog: pipelineCatalog }),
  createSourceModule({
    connectors: createSourceConnectors(),
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    gate: (db) => createNamespacePluginGate({ db, catalog: pipelineCatalog }),
    namespaceAccess: (db) => namespaceAccessFor(db),
    onServices: (services) => {
      sourceServices.services = services;
    },
  }),
  createCatalogModule({
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    sensitivity: (db) => createSensitivityGate(createPermissionService(db)),
    permission: (db) => createPermissionService(db),
  }),
  createStorageModule({
    storage,
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    sensitivity: (db) => createSensitivityGate(createPermissionService(db)),
    catalog: (db) => new CatalogService({ db, repository: new PostgresCatalogRepository(db) }),
    onServices: (services) => {
      storageServices.services = services;
    },
  }),
  createPipelineModule({
    catalog: pipelineCatalog,
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    orchestrator: (db) => pipelineRuntimeFor(db).orchestrator,
  }),
  createPluginModule({
    catalog: pipelineCatalog,
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    allowedHosts: parseAllowedHosts(process.env.PLUGIN_ALLOWED_HOSTS ?? ""),
    callbackSecret: process.env.PLUGIN_CALLBACK_SECRET ?? "",
    storagePlugin: () => {
      const services = storageServices.services;
      if (services === undefined) {
        throw new AppError("internal_error", 500, "storage_not_ready");
      }
      return pluginRuntimeStoragePort(services);
    },
    onServices: (services) => {
      pluginServiceHolder.directory = services.directory;
      pluginServiceHolder.invoker = services.invoker;
    },
  }),
  createDocumentModule({
    storage,
    pipelineStarter,
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    passages: (db) => createPassageList(db),
    acl: (db) => createResourceAclService(db),
    members: (db) => createMemberDirectory(db),
    gate: (db) => createNamespacePluginGate({ db, catalog: pipelineCatalog }),
    gateway: () => {
      const services = modelGateway.services;
      if (services === undefined) {
        throw new AppError("internal_error", 500, "model_gateway_not_ready");
      }
      return services.gateway;
    },
    versionRestorer: () => ({
      async restore(input) {
        const services = passageServicesHolder.services;
        if (services === undefined) {
          throw new AppError("internal_error", 500, "passage_service_not_ready");
        }
        await services.service.rollbackVersion(input);
      },
    }),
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
        pipelineStarter: pipelineStarter(db),
        gate: createNamespacePluginGate({ db, catalog: pipelineCatalog }),
      }),
    gateway: () => {
      const services = modelGateway.services;
      if (services === undefined) {
        throw new AppError("internal_error", 500, "model_gateway_not_ready");
      }
      return services.gateway;
    },
    evidence: (db) => createPassageEvidenceWriter(db),
    chunkAcl: (db) => createChunkAclResolver(db),
    onServices: (services) => {
      passageServicesHolder.services = services;
    },
    ...(elasticsearchConfig === undefined || elasticsearchClient === undefined
      ? {}
      : {
          elasticsearch: {
            client: elasticsearchClient,
            index: elasticsearchConfig.index,
            refresh: elasticsearchConfig.refresh,
          },
        }),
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
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    gate: (db) => createNamespacePluginGate({ db, catalog: pipelineCatalog }),
    ...(elasticsearchSearch === undefined ? {} : { esSearch: elasticsearchSearch }),
    // Graph recall shares one authority between the retriever (issue) and the
    // search port (verify); embeddings resolve lazily from the model gateway.
    graph: (db) => {
      const { authority, port } = createGraphSearchPort({
        db,
        embeddings: {
          primaryProfile: async (orgId, scene) =>
            modelGateway.services?.gateway.primaryProfile(orgId, scene),
          embed: async (request) => {
            const gateway = modelGateway.services?.gateway;
            if (gateway === undefined) {
              throw new AppError("internal_error", 500, "model_gateway_not_ready");
            }
            return gateway.embed(request);
          },
        },
      });
      return new GraphRetriever({
        port,
        authority,
        gate: createNamespacePluginGate({ db, catalog: pipelineCatalog }),
      });
    },
    storage,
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
      // Context assembles document prompts only; graph knowledge reaches chat
      // through the dedicated graph reader, so graph items are filtered out.
      return {
        query: async (input: Parameters<ContextRetrievalPort["query"]>[0]) => {
          const output = await service.query(input);
          return {
            degraded: output.degraded,
            items: output.items.filter(
              (item): item is Extract<RetrievalItem, { kind: "passage" | "qa" }> =>
                item.kind === "passage" || item.kind === "qa",
            ),
          };
        },
      };
    },
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    gate: (db) => createNamespacePluginGate({ db, catalog: pipelineCatalog }),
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
    graph: (db) => graphChatPortFor(db),
    agentTools: {
      gate: (db) => createNamespacePluginGate({ db, catalog: pipelineCatalog }),
      configs: (db) => new PostgresNamespacePluginRepository(db),
      web: createWebTools(),
    },
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    gate: (db) => createNamespacePluginGate({ db, catalog: pipelineCatalog }),
    onService: (service) => {
      accessServices.chat = service;
    },
    onAgentDirectory: (directory) => {
      agentDirectoryHolder.directory = directory;
    },
    onTurnCompleted: async (event) => {
      const enqueuer = memoryEnqueuerHolder.enqueuer;
      if (enqueuer === undefined) {
        throw new AppError("internal_error", 500, "memory_enqueuer_not_ready");
      }
      await enqueuer.submit(event);
    },
  }),
  createMemoryModule({
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    sensitivity: (db) => createSensitivityGate(createPermissionService(db)),
    permission: (db) => createPermissionService(db),
    // chat registers first, so the holder is filled by request time; the
    // delegator reads it lazily to survive the module-order indirection.
    agentDirectory: () => ({
      async findByPublicId(orgId, publicId) {
        return memoryAgentDirectory().findByPublicId(orgId, publicId);
      },
      async exists(orgId, agentId) {
        return memoryAgentDirectory().exists(orgId, agentId);
      },
      async get(orgId, agentId) {
        return memoryAgentDirectory().get(orgId, agentId);
      },
    }),
    catalog: (db) => new CatalogService({ db, repository: new PostgresCatalogRepository(db) }),
    // Task 7: vectors are written and blended only when an embedding profile
    // exists; the lazy resolver survives module order like the passage gateway.
    embeddingGateway: () => {
      const services = modelGateway.services;
      if (services === undefined) {
        throw new AppError("internal_error", 500, "model_gateway_not_ready");
      }
      return createMemoryEmbeddingGateway(services.gateway);
    },
    onEnqueuer: (enqueuer) => {
      memoryEnqueuerHolder.enqueuer = enqueuer;
    },
    onServices: (services) => {
      memoryServices.services = services;
    },
  }),
  // Task 5: federated query. storage/memory/chat register first, so every
  // holder is filled; the resolvables still read them lazily per call.
  // T6 injects the internal adapters via retrieval/memory below; T7/T8 add the rest.
  createQueryModule({
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    sensitivity: (db) => createSensitivityGate(createPermissionService(db)),
    agentDirectory: () => ({
      async findByPublicId(orgId, publicId) {
        return memoryAgentDirectory().findByPublicId(orgId, publicId);
      },
    }),
    files: () => {
      const services = storageServices.services;
      if (services === undefined) {
        throw new AppError("internal_error", 500, "storage_not_ready");
      }
      return services.fileService;
    },
    catalog: (db) => new CatalogService({ db, repository: new PostgresCatalogRepository(db) }),
    // T6 internal adapters: plain delegators so nothing is required at register
    // time and module-order shifts fail per call instead of at startup.
    retrieval: {
      query: (input) => {
        const service = retrieval.service;
        if (service === undefined) {
          throw new AppError("internal_error", 500, "retrieval_not_ready");
        }
        return service.query(input);
      },
    },
    memory: {
      recall: (actor, input) => {
        const services = memoryServices.services;
        if (services === undefined) {
          throw new AppError("internal_error", 500, "memory_not_ready");
        }
        return services.recallService.recall(actor, input);
      },
    },
    // T7 adapters (R10): lazy per-call delegators — a missing module fails as
    // source_not_ready / storage_not_ready at query time, never at startup.
    database: () => ({
      connections: {
        async resolveAuthorizedByPublicId(orgId, namespaceId, publicId) {
          const connections = sourceServices.services?.connections;
          if (connections === undefined) {
            throw new AppError("internal_error", 500, "source_not_ready");
          }
          return connections.resolveAuthorizedByPublicId(orgId, namespaceId, publicId);
        },
      },
      connector: {
        queryReadonly: (config, sql, params) => {
          const connector = sourceServices.services?.connector;
          if (connector === undefined) {
            throw new AppError("internal_error", 500, "source_not_ready");
          }
          return connector.queryReadonly(config, sql, params);
        },
        // No-op when the underlying connector has no validator, same as absent.
        validateReadonlyQuery: (sql) => {
          sourceServices.services?.connector?.validateReadonlyQuery?.(sql);
        },
      },
    }),
    objectFiles: () => ({
      async listFiles(input) {
        const services = storageServices.services;
        if (services === undefined) {
          throw new AppError("internal_error", 500, "storage_not_ready");
        }
        return services.fileService.listFiles(input);
      },
    }),
    // T8 SaaS source: defaults resolve to process.env + global fetch at execute.
    saas: {},
    // T8 plugin source: lazy delegators onto the plugin module holder — an
    // unregistered plugin module fails as plugin_not_ready per call, never at
    // startup. Empty PLUGIN_CALLBACK_SECRET refuses calls inside the invoker.
    plugin: () => ({
      directory: {
        async findActive(input) {
          const directory = pluginServiceHolder.directory;
          if (directory === undefined) {
            throw new AppError("internal_error", 500, "plugin_not_ready");
          }
          return directory.findActive(input);
        },
        async listQuerySources(input) {
          const directory = pluginServiceHolder.directory;
          if (directory === undefined) {
            throw new AppError("internal_error", 500, "plugin_not_ready");
          }
          return directory.listQuerySources(input);
        },
      },
      invoker: {
        async invoke(input) {
          const invoker = pluginServiceHolder.invoker;
          if (invoker === undefined) {
            throw new AppError("internal_error", 500, "plugin_not_ready");
          }
          return invoker.invoke(input);
        },
      },
    }),
  }),
  createApiFacadeModule({
    authenticator: (db) => createTenancyAuthenticator(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    tenancy: () => tenancyServices.tenancy,
    departments: () => tenancyServices.departments,
    members: (db) => createMemberDirectory(db),
    acl: (db) => createResourceAclService(db),
    documents: () => accessServices.documents,
    retrieval: () => retrieval.service,
    chunks: (db) => createPassageList(db),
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
