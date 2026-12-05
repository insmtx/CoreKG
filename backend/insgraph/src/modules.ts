import type { ModuleDefinition } from "@corekg/framework";
import { createCurationModule } from "@corekg/curation";
import { createExtractionModule, createReviewCandidateStore } from "@corekg/extraction";
import { createGatewayModule } from "@corekg/gateway";
import {
  createAuthorizer,
  createPermissionModule,
  createPermissionService,
  createSpaceAclService,
} from "@corekg/permission";
import {
  createGraphDirectory,
  createGraphPublicationWriter,
  createSemanticModule,
} from "@corekg/semantic";
import {
  createSpaceDirectory,
  createSpaceWriter,
  createTenancyAuthenticator,
  createTenancyModule,
} from "@corekg/tenancy";

// 图谱 API：权限与空间复用 tenancy / permission，业务只在 semantic。
// 外部 provider 在 corekg 注入；这里只做鉴权与图谱路由。
export const modules: readonly ModuleDefinition[] = [
  createGatewayModule({ authenticator: (db) => createTenancyAuthenticator(db) }),
  createTenancyModule({ spaceAccess: (db) => createSpaceAclService(db) }),
  createPermissionModule(),
  createSemanticModule({
    authenticator: (db) => createTenancyAuthenticator(db),
    spaceDirectory: (db) => createSpaceDirectory(db),
    graphSpaces: (db) => createSpaceWriter(db, createSpaceAclService(db)),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
    readableSpaces: (db) => {
      const service = createPermissionService(db);
      return {
        async readSpaceIds(caller) {
          const type = caller.kind === "api_key" ? "api_key" : "user";
          const subjectId = type === "api_key" ? caller.apiKeyId : caller.userId;
          if (subjectId === undefined) {
            return [];
          }
          return service.reachableSpaceIds({
            orgId: caller.orgId,
            subjectType: type,
            subjectId,
            action: "read",
          });
        },
      };
    },
  }),
  createExtractionModule({
    directory: (db) => createGraphDirectory(db),
    authenticator: (db) => createTenancyAuthenticator(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
  }),
  createCurationModule({
    candidates: (db) => createReviewCandidateStore(db),
    directory: (db) => createGraphDirectory(db),
    writer: (db) => createGraphPublicationWriter(db),
    authenticator: (db) => createTenancyAuthenticator(db),
    authorizer: (db) => createAuthorizer(createPermissionService(db)),
  }),
];
