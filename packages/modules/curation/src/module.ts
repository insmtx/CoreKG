import {
  allowAllPluginGate,
  type Db,
  type ModuleDefinition,
  type NamespacePluginGate,
} from "@corekg/framework";
import { CurationService } from "./application/curation-service.js";
import { PublishRecordService } from "./application/publish-record-service.js";
import type {
  CandidateStore,
  GraphDirectory,
  PublicationWriter,
  PublishRecordRestorer,
  ReviewerRolePort,
} from "./application/ports.js";
import { PostgresCurationRepository } from "./infrastructure/postgres-curation.repository.js";
import {
  registerCurationRoutes,
  type CurationAuthenticator,
  type CurationAuthorizer,
} from "./interfaces/curation.routes.js";

export interface CurationModuleDeps {
  candidates: (db: Db) => CandidateStore;
  directory: (db: Db) => GraphDirectory;
  writer: (db: Db) => PublicationWriter;
  roles: (db: Db) => ReviewerRolePort;
  restorer: (db: Db) => PublishRecordRestorer;
  authenticator: (db: Db) => CurationAuthenticator;
  authorizer: (db: Db) => CurationAuthorizer;
  /** Capability gate for curation writes; defaults to allow-all. */
  gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate);
}

export function createCurationModule(deps: CurationModuleDeps): ModuleDefinition {
  return {
    name: "curation",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("curation module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      const directory = deps.directory(db);
      const repository = new PostgresCurationRepository(db);
      const gate =
        deps.gate === undefined
          ? allowAllPluginGate
          : typeof deps.gate === "function"
            ? deps.gate(db)
            : deps.gate;
      registerCurationRoutes(app, {
        service: new CurationService(
          deps.candidates(db),
          directory,
          deps.writer(db),
          repository,
        ),
        publishRecords: new PublishRecordService(repository, directory),
        directory,
        authenticator: deps.authenticator(db),
        authorizer: deps.authorizer(db),
        roles: deps.roles(db),
        restorer: deps.restorer(db),
        gate,
      });
    },
  };
}
