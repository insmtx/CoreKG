import type { Db, ModuleDefinition } from "@corekg/framework";
import type { AuthorizerLike, DocumentService } from "@corekg/document";
import type { ResourceAclService } from "@corekg/permission";
import type { RetrievalService } from "@corekg/retrieval";
import type { PassageListPort } from "@corekg/passage";
import type {
  Authenticator,
  DepartmentService,
  MemberDirectory,
  TenancyService,
} from "@corekg/tenancy";
import { registerApiFacadeRoutes } from "./routes.js";

export interface ApiFacadeModuleDeps {
  authenticator: (db: Db) => Authenticator;
  authorizer: (db: Db) => AuthorizerLike;
  tenancy: () => TenancyService | undefined;
  departments: () => DepartmentService | undefined;
  members: (db: Db) => MemberDirectory;
  acl: (db: Db) => ResourceAclService;
  documents: () => DocumentService | undefined;
  retrieval: () => RetrievalService | undefined;
  chunks: (db: Db) => PassageListPort;
}

export function createApiFacadeModule(deps: ApiFacadeModuleDeps): ModuleDefinition {
  return {
    name: "api-facade",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("api facade skipped: DATABASE_URL is not set");
        return;
      }
      const tenancy = deps.tenancy();
      const departments = deps.departments();
      const documents = deps.documents();
      const retrieval = deps.retrieval();
      if (
        tenancy === undefined ||
        departments === undefined ||
        documents === undefined ||
        retrieval === undefined
      ) {
        context.logger.warn("api facade skipped: a source service did not register");
        return;
      }
      registerApiFacadeRoutes(app, {
        authenticator: deps.authenticator(context.db),
        authorizer: deps.authorizer(context.db),
        tenancy,
        departments,
        members: deps.members(context.db),
        acl: deps.acl(context.db),
        documents,
        retrieval,
        chunks: deps.chunks(context.db),
      });
    },
  };
}
