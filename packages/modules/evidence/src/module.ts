import type { Db, ModuleDefinition } from "@corekg/framework";
import { EvidenceService } from "./application/evidence-service.js";
import { PostgresEvidenceRepository } from "./infrastructure/postgres-evidence.repository.js";
import { registerEvidenceRoutes } from "./interfaces/evidence.routes.js";
import {
  registerPublicEvidenceRoutes,
  type EvidenceAuthenticator,
  type EvidenceCaller,
} from "./interfaces/public-evidence.routes.js";

export interface EvidenceModuleDeps {
  /** Defaults to `INTERNAL_API_TOKEN`; without it the internal routes stay off. */
  token?: string;
  env?: NodeJS.ProcessEnv;
  /** Built from the module db; without it the public route stays off. */
  authenticator?: EvidenceAuthenticator | ((db: Db) => EvidenceAuthenticator);
  /** Factory so the permission service is built from the module db. */
  canReadSpace?: (db: Db) => (caller: EvidenceCaller, namespaceId: number) => Promise<boolean>;
}

export function createEvidenceModule(deps: EvidenceModuleDeps = {}): ModuleDefinition {
  return {
    name: "evidence",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("evidence module skipped: DATABASE_URL is not set");
        return;
      }
      const service = new EvidenceService(new PostgresEvidenceRepository(context.db));

      if (deps.authenticator !== undefined && deps.canReadSpace !== undefined) {
        const authenticator =
          typeof deps.authenticator === "function"
            ? deps.authenticator(context.db)
            : deps.authenticator;
        registerPublicEvidenceRoutes(app, {
          service,
          authenticator,
          canReadSpace: deps.canReadSpace(context.db),
        });
      } else {
        context.logger.warn("public evidence route skipped: authenticator is not provided");
      }

      const token = deps.token ?? (deps.env ?? process.env).INTERNAL_API_TOKEN ?? "";
      if (token === "") {
        context.logger.warn("evidence internal routes skipped: INTERNAL_API_TOKEN is not set");
        return;
      }
      registerEvidenceRoutes(app, { service, token });
    },
  };
}
