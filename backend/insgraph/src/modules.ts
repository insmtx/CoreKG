import {
  AppError,
  createPluginCatalog,
  type Db,
  type ModuleDefinition,
} from "@corekg/framework";
import { createCurationModule } from "@corekg/curation";
import {
  createExtractionModule,
  createModelProfileDirectory,
  createReviewCandidateStore,
  createSourceCandidateReader,
} from "@corekg/extraction";
import { createGatewayModule } from "@corekg/gateway";
import { OpenAiCompatibleDriver } from "@corekg/integrations";
import { createModelGatewayModule, type ModelGatewayServices } from "@corekg/model-gateway";
import {
  createAuthorizer,
  createGraphReadContextAuthority,
  createNamespaceRolePort,
  createPermissionModule,
  createPermissionService,
  createPostgresReadFilter,
  createSpaceAclService,
} from "@corekg/permission";
import {
  createNamespacePluginGate,
  createPluginModule,
  type PluginRuntimeStoragePort,
} from "@corekg/plugin";
import {
  createExtractionCandidateValidator,
  createGraphDirectory,
  createGraphPublicationWriter,
  createOntologyReader,
  createPublishRecordRestorer,
  createSemanticModule,
  semanticGraphManifest,
} from "@corekg/semantic";
import {
  createSpaceDirectory,
  createTenancyAuthenticator,
  createTenancyModule,
} from "@corekg/tenancy";

// 图谱 API：权限与命名空间复用 tenancy / permission，业务只在 semantic。
// 外部 provider 在 corekg 注入；这里只做鉴权与图谱路由。
const modelGateway: { services?: ModelGatewayServices } = {};

// Graphs mount on existing Namespaces; semantic.graph is the only capability here.
const catalog = createPluginCatalog([semanticGraphManifest]);
const pluginGate = (db: Db) => createNamespacePluginGate({ db, catalog });

// insgraph runs no storage module; plugin runtime calls are rejected at use.
const storageUnavailable = (): Promise<never> =>
  Promise.reject(new AppError("internal_error", 500, "plugin_storage_not_configured"));
const pluginRuntimeStorage: PluginRuntimeStoragePort = {
  putPluginFile: storageUnavailable,
  getPluginFile: storageUnavailable,
  listPluginFiles: storageUnavailable,
  openPluginFile: storageUnavailable,
  deletePluginFile: storageUnavailable,
  getQuota: storageUnavailable,
  createCollection: storageUnavailable,
  listCollections: storageUnavailable,
  deleteCollection: storageUnavailable,
  putRecord: storageUnavailable,
  queryRecords: storageUnavailable,
  deleteRecord: storageUnavailable,
};

export const modules: readonly ModuleDefinition[] = [
  createGatewayModule({ authenticator: (db) => createTenancyAuthenticator(db) }),
  createTenancyModule({ spaceAccess: (db) => createSpaceAclService(db) }),
  createPermissionModule(),
  createPluginModule({
    catalog,
    authenticator: (db) => createTenancyAuthenticator(db),
    spaces: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    storagePlugin: pluginRuntimeStorage,
  }),
  createModelGatewayModule({
    driver: new OpenAiCompatibleDriver(),
    authenticator: (db) => createTenancyAuthenticator(db),
    onServices: (services) => {
      modelGateway.services = services;
    },
  }),
  createSemanticModule({
    authenticator: (db) => createTenancyAuthenticator(db),
    namespaceDirectory: (db) => createSpaceDirectory(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    graphReadAuthority: (db) =>
      createGraphReadContextAuthority({
        readFilter: createPostgresReadFilter(),
        authorize: createAuthorizer(createPermissionService(db)),
      }),
    gateway: () => {
      const services = modelGateway.services;
      if (services === undefined) {
        throw new AppError("internal_error", 500, "model_gateway_not_ready");
      }
      return services.gateway;
    },
    readableNamespaces: (db) => {
      const service = createPermissionService(db);
      return {
        async readNamespaceIds(caller) {
          const type = caller.kind === "api_key" ? "api_key" : "user";
          const subjectId = type === "api_key" ? caller.apiKeyId : caller.userId;
          if (subjectId === undefined) {
            return [];
          }
          return service.reachableNamespaceIds({
            orgId: caller.orgId,
            subjectType: type,
            subjectId,
            action: "read",
          });
        },
      };
    },
    gate: pluginGate,
    sourceCandidates: (db) => createSourceCandidateReader(db),
    graphEmbeddings: () => modelGateway.services?.gateway,
    namespaceRoles: (db) => createNamespaceRolePort(db),
  }),
  createExtractionModule({
    directory: (db) => createGraphDirectory(db),
    ontology: (db) => createOntologyReader(db),
    validator: (db) => createExtractionCandidateValidator(db),
    modelProfiles: () => {
      const services = modelGateway.services;
      return services === undefined ? undefined : createModelProfileDirectory(services.repository);
    },
    authenticator: (db) => createTenancyAuthenticator(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    gate: pluginGate,
  }),
  createCurationModule({
    candidates: (db) => createReviewCandidateStore(db),
    directory: (db) => createGraphDirectory(db),
    writer: (db) => createGraphPublicationWriter(db),
    roles: (db) => createNamespaceRolePort(db),
    restorer: (db) => createPublishRecordRestorer(db),
    authenticator: (db) => createTenancyAuthenticator(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    gate: pluginGate,
  }),
];
