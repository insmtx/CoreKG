import multipart from "@fastify/multipart";
import {
  AppError,
  PostgresOutboxWriter,
  allowAllPluginGate,
  readImportText,
  type Db,
  type ImportModelGateway,
  type ModuleDefinition,
  type NamespacePluginGate,
  type ObjectStoragePort,
} from "@corekg/framework";
import { DocumentService } from "./application/document-service.js";
import { QaPairImportService } from "./application/qa-pair-import-service.js";
import { QaPairService } from "./application/qa-pair-service.js";
import { TagImportService } from "./application/tag-import-service.js";
import { TagService } from "./application/tag-service.js";
import { UploadService } from "./application/upload-service.js";
import type { PipelineStarter, VersionRestorer } from "./application/ports.js";
import { PostgresDocumentRepository } from "./infrastructure/postgres-document.repository.js";
import { PostgresExcelRepository } from "./infrastructure/postgres-excel.repository.js";
import { PostgresQaPairRepository } from "./infrastructure/postgres-qa-pair.repository.js";
import { PostgresTagRepository } from "./infrastructure/postgres-tag.repository.js";
import { PostgresUploadRepository } from "./infrastructure/postgres-upload.repository.js";
import { registerExcelRoutes } from "./interfaces/excel.routes.js";
import { registerQaPairRoutes } from "./interfaces/qa-pair.routes.js";
import { registerTagRoutes } from "./interfaces/tag.routes.js";
import { registerUploadRoutes } from "./interfaces/upload.routes.js";
import {
  registerAclRoutes,
  type MemberDirectoryLike,
  type ResourceAclAdminLike,
} from "./interfaces/acl.routes.js";
import {
  registerDocumentRoutes,
  type AuthorizerLike,
  type DocumentAuthenticator,
  type SpaceDirectoryLike,
} from "./interfaces/document.routes.js";
import {
  registerPassagesRoutes,
  type PassageListPort,
} from "./interfaces/passages.routes.js";

const DEFAULT_UPLOAD_MAX_BYTES = 1024 * 1024 * 1024;

export interface DocumentModuleDeps {
  storage: ObjectStoragePort;
  authenticator: DocumentAuthenticator | ((db: Db) => DocumentAuthenticator);
  spaces: SpaceDirectoryLike | ((db: Db) => SpaceDirectoryLike);
  authorizer: AuthorizerLike | ((db: Db) => AuthorizerLike);
  pipelineStarter: PipelineStarter | ((db: Db) => PipelineStarter);
  /** Passage read port; without it the `/v3/documents/:id/passages` route stays off. */
  passages?: PassageListPort | ((db: Db) => PassageListPort);
  /** Document ACL admin and member lookup; both must be injected for the ACL routes. */
  acl?: ResourceAclAdminLike | ((db: Db) => ResourceAclAdminLike);
  members?: MemberDirectoryLike | ((db: Db) => MemberDirectoryLike);
  /** Namespace plugin gate for content/tag/qa write paths; defaults to allow-all. */
  gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate);
  /** Model gateway for tag smart import; unresolved calls fail with model_not_configured. */
  gateway?: ImportModelGateway | ((db: Db) => ImportModelGateway);
  /** Rebuilds an older version before switching current back to it (rollback). */
  versionRestorer?: VersionRestorer | ((db: Db) => VersionRestorer);
  /** Lets the backend hand the service to an adapter without a second assembly. */
  onService?: (service: DocumentService) => void;
  env?: NodeJS.ProcessEnv;
}

function resolve<T>(value: T | ((db: Db) => T), db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

export function createDocumentModule(deps: DocumentModuleDeps): ModuleDefinition {
  return {
    name: "document",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("document module skipped: DATABASE_URL is not set");
        return;
      }
      const env = deps.env ?? process.env;
      const maxBytes = Number(env.UPLOAD_MAX_BYTES);
      const fileSize =
        Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_UPLOAD_MAX_BYTES;
      app.register(multipart, { limits: { fileSize, files: 20, fields: 20 } });

      const gate = deps.gate === undefined ? allowAllPluginGate : resolve(deps.gate, context.db);
      const documentRepository = new PostgresDocumentRepository(context.db);
      const excelRepository = new PostgresExcelRepository(context.db);
      const service = new DocumentService({
        db: context.db,
        repository: documentRepository,
        storage: deps.storage,
        outbox: new PostgresOutboxWriter(),
        pipelineStarter: resolve(deps.pipelineStarter, context.db),
        excel: excelRepository,
        gate,
        ...(deps.versionRestorer === undefined
          ? {}
          : { versionRestorer: resolve(deps.versionRestorer, context.db) }),
      });
      const authenticator = resolve(deps.authenticator, context.db);
      const spaces = resolve(deps.spaces, context.db);
      const authorizer = resolve(deps.authorizer, context.db);
      const db = context.db;
      const tags = new TagService(db, new PostgresTagRepository(db));
      const gatewayDep = deps.gateway;
      const gateway: ImportModelGateway =
        gatewayDep === undefined
          ? {
              chat: async () => {
                throw new AppError("model_not_configured", 503, "model_not_configured", {
                  scene: "qa",
                });
              },
            }
          : {
              chat: (input) => resolve(gatewayDep, db).chat(input),
            };
      const tagImporter = new TagImportService({ tags, gateway });
      registerDocumentRoutes(app, { service, authenticator, spaces, authorizer, tags });
      registerTagRoutes(app, {
        service: tags,
        documents: service,
        importer: tagImporter,
        readFile: (fileName, body) =>
          readImportText(fileName, body, { errorPrefix: "tag_import" }),
        authenticator,
        authorizer,
        spaces,
        gate,
      });
      if (deps.passages !== undefined) {
        registerPassagesRoutes(app, {
          service,
          authenticator,
          authorizer,
          passages: resolve(deps.passages, context.db),
        });
      }
      deps.onService?.(service);
      registerExcelRoutes(app, {
        service,
        sheets: excelRepository,
        authenticator,
        spaces,
        authorizer,
      });
      const qaPairs = new QaPairService({
        db: context.db,
        repository: new PostgresQaPairRepository(context.db),
      });
      registerQaPairRoutes(app, {
        service: qaPairs,
        importer: new QaPairImportService({ qa: qaPairs, gateway }),
        readFile: (fileName, body) =>
          readImportText(fileName, body, { errorPrefix: "qa_import" }),
        resolveFileSource: async ({
          orgId,
          namespaceId,
          fileName,
          sheetName,
          sheetIndex,
        }) => {
          const node = await documentRepository.findNodeByName(namespaceId, null, fileName);
          if (node === undefined || node.documentId === null) {
            return undefined;
          }
          const document = await documentRepository.findDocumentById(node.documentId);
          if (
            document === undefined ||
            document.status !== "active" ||
            document.orgId !== orgId ||
            document.namespaceId !== namespaceId
          ) {
            return undefined;
          }
          const sheets = await excelRepository.listSheets(document.id);
          const sheet =
            sheets.find((item) => item.sheetIndex === sheetIndex) ??
            sheets.find((item) => item.sheetName === sheetName);
          return {
            documentPublicId: document.publicId,
            ...(sheet === undefined ? {} : { sheetPublicId: sheet.publicId }),
          };
        },
        authenticator,
        spaces,
        authorizer,
        gate,
      });
      registerUploadRoutes(app, {
        service: new UploadService({
          db: context.db,
          storage: deps.storage,
          repository: new PostgresUploadRepository(context.db),
        }),
        authenticator,
        spaces,
        authorizer,
        publicBaseUrl: env.PUBLIC_BASE_URL || undefined,
      });
      if (deps.acl !== undefined && deps.members !== undefined) {
        registerAclRoutes(app, {
          service,
          authenticator,
          authorizer,
          acl: resolve(deps.acl, context.db),
          members: resolve(deps.members, context.db),
        });
      }
    },
  };
}
