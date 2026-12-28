import {
  allowAllPluginGate,
  type Db,
  type ModuleDefinition,
  type NamespacePluginGate,
} from "@corekg/framework";
import { createExtractionEnqueuer } from "./application/extraction-enqueuer.js";
import { CandidateService } from "./application/candidate-service.js";
import type { ExtractionRunnerDeps } from "./application/extraction-runner.js";
import { ExtractionRunner } from "./application/extraction-runner.js";
import { ExtractionService } from "./application/extraction-service.js";
import type {
  CandidateValidator,
  ExtractionRepository,
  GraphDirectory,
  ModelProfileDirectory,
  OntologyReader,
} from "./application/ports.js";
import { createExtractionAccess } from "./infrastructure/extraction-access.js";
import { PostgresExtractionRepository } from "./infrastructure/postgres-extraction.repository.js";
import {
  registerExtractionRoutes,
  type ExtractionAuthenticator,
  type ExtractionAuthorizer,
} from "./interfaces/extraction.routes.js";

export interface ExtractionModuleDeps {
  directory: (db: Db) => GraphDirectory;
  ontology: (db: Db) => OntologyReader;
  /** Optional model-profile source; absent degrades to "unresolved" snapshot fields. */
  modelProfiles?: (db: Db) => ModelProfileDirectory | undefined;
  authenticator: (db: Db) => ExtractionAuthenticator;
  authorizer: (db: Db) => ExtractionAuthorizer;
  /** Capability gate for extraction triggers; defaults to allow-all. */
  gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate);
  /** Semantic candidate validation; absent degrades to structural-only checks. */
  validator?: (db: Db) => CandidateValidator;
}

export function createExtractionModule(deps: ExtractionModuleDeps): ModuleDefinition {
  return {
    name: "extraction",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("extraction module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      const directory = deps.directory(db);
      const gate =
        deps.gate === undefined
          ? allowAllPluginGate
          : typeof deps.gate === "function"
            ? deps.gate(db)
            : deps.gate;
      const modelProfiles = deps.modelProfiles?.(db);
      const repository = new PostgresExtractionRepository(db);
      const validator = deps.validator?.(db);
      const service = new ExtractionService(
        repository,
        directory,
        createExtractionEnqueuer(db),
        {
          ontology: deps.ontology(db),
          ...(modelProfiles === undefined ? {} : { modelProfiles }),
          warn: (message) => {
            context.logger.warn(message);
          },
        },
      );
      registerExtractionRoutes(app, {
        service,
        candidates: new CandidateService(repository, validator),
        directory,
        authenticator: deps.authenticator(db),
        authorizer: deps.authorizer(db),
        gate,
      });
    },
  };
}

export interface ExtractionRunnerFactoryDeps
  extends Omit<ExtractionRunnerDeps, "repository" | "access"> {
  db: Db;
  repository?: ExtractionRepository;
  /** Capability gate used for the consumption-time recheck; defaults to allow-all. */
  gate?: NamespacePluginGate;
}

/** Worker-side factory; the module and the worker share one implementation. */
export function createExtractionRunner(deps: ExtractionRunnerFactoryDeps): ExtractionRunner {
  return new ExtractionRunner({
    repository: deps.repository ?? new PostgresExtractionRepository(deps.db),
    directory: deps.directory,
    ontology: deps.ontology,
    gateway: deps.gateway,
    evidence: deps.evidence,
    access: createExtractionAccess({ db: deps.db, gate: deps.gate ?? allowAllPluginGate }),
    ...(deps.validator === undefined ? {} : { validator: deps.validator }),
    ...(deps.concurrency === undefined ? {} : { concurrency: deps.concurrency }),
    ...(deps.maxBatchTokens === undefined ? {} : { maxBatchTokens: deps.maxBatchTokens }),
  });
}
