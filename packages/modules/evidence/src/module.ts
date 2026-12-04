import type { ModuleDefinition } from "@corekg/framework";
import { EvidenceService } from "./application/evidence-service.js";
import { PostgresEvidenceRepository } from "./infrastructure/postgres-evidence.repository.js";
import { registerEvidenceRoutes } from "./interfaces/evidence.routes.js";

export interface EvidenceModuleDeps {
  /** Defaults to `INTERNAL_API_TOKEN`; without it the internal routes stay off. */
  token?: string;
  env?: NodeJS.ProcessEnv;
}

export function createEvidenceModule(deps: EvidenceModuleDeps = {}): ModuleDefinition {
  return {
    name: "evidence",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("evidence module skipped: DATABASE_URL is not set");
        return;
      }
      const token = deps.token ?? (deps.env ?? process.env).INTERNAL_API_TOKEN ?? "";
      if (token === "") {
        context.logger.warn("evidence routes skipped: INTERNAL_API_TOKEN is not set");
        return;
      }
      registerEvidenceRoutes(app, {
        service: new EvidenceService(new PostgresEvidenceRepository(context.db)),
        token,
      });
    },
  };
}
