import { createHash } from "node:crypto";
import {
  allowAllPluginGate,
  readImportText,
  withTransaction,
  writeAuditLog,
  type Db,
  type ModuleDefinition,
  type NamespacePluginGate,
  type ObjectStoragePort,
} from "@corekg/framework";
import { LexiconImportService } from "./application/lexicon-import-service.js";
import { LexiconService } from "./application/lexicon-service.js";
import { RetrievalService } from "./application/retrieval-service.js";
import {
  resolveRetrievalConfig,
  type RetrievalConfig,
} from "./domain/retrieval-config.js";
import { mergeIntentWeights } from "./domain/intent-weights.js";
import type { EvidenceLookupPort, GraphRetrieverPort, RetrievalAclPort } from "./application/ports.js";
import { PostgresLexiconRepository } from "./infrastructure/postgres-lexicon.repository.js";
import { PostgresQaSearch } from "./infrastructure/postgres-qa-search.js";
import { createIrAssetResolver } from "./infrastructure/ir-asset-resolver.js";
import {
  registerLexiconRoutes,
  type LexiconAuthorizerLike,
} from "./interfaces/lexicon.routes.js";
import { PostgresPassageSearch, type ElasticsearchKeywordPort } from "@corekg/passage";
import {
  registerRetrievalRoutes,
  type RetrievalAuthenticator,
  type NamespaceDirectoryLike,
} from "./interfaces/retrieval.routes.js";

/** Structural slice of the model gateway that retrieval needs. */
export interface RetrievalGateway {
  primaryProfile(
    orgId: number,
    scene: "embedding" | "rerank",
  ): Promise<{ id: number } | undefined>;
  embed(input: {
    orgId: number;
    profileId: number;
    texts: string[];
  }): Promise<{ vectors: Array<number[] | null> }>;
  rerank(input: {
    orgId: number;
    profileId: number;
    query: string;
    documents: string[];
    topN: number;
  }): Promise<Array<{ index: number; score: number }>>;
  chat(input: {
    orgId: number;
    scene: "qa";
    messages: Array<{ role: "system" | "user"; content: string }>;
    temperature?: number;
    maxTokens?: number;
  }): Promise<{ content: string }>;
}

type Resolvable<T> = T | ((db: Db) => T);

export interface RetrievalModuleDeps {
  gateway: Resolvable<RetrievalGateway>;
  acl: Resolvable<RetrievalAclPort>;
  evidence: Resolvable<EvidenceLookupPort>;
  authenticator: Resolvable<RetrievalAuthenticator>;
  spaces: Resolvable<NamespaceDirectoryLike>;
  authorizer: Resolvable<LexiconAuthorizerLike>;
  /** Namespace plugin gate for lexicon/QA capabilities; defaults to allow-all. */
  gate?: Resolvable<NamespacePluginGate>;
  /** Optional ES keyword retriever; gated per namespace by `retriever.es`. */
  esSearch?: Resolvable<ElasticsearchKeywordPort>;
  /** Optional graph retriever (semantic port + shared authority); gated by `semantic.graph`. */
  graph?: Resolvable<GraphRetrieverPort>;
  /** Object storage used to resolve structured IR blocks for search results. */
  storage?: ObjectStoragePort;
  /** Lets the backend hand the same engine to chat/context without a second assembly. */
  onService?: (service: RetrievalService) => void;
  /** Defaults to `INTERNAL_API_TOKEN`; without it internal routes stay off. */
  token?: string;
  /** Retrieval tuning overrides; env values are read when omitted. */
  config?: Partial<RetrievalConfig>;
  env?: NodeJS.ProcessEnv;
}

export function createRetrievalModule(deps: RetrievalModuleDeps): ModuleDefinition {
  return {
    name: "retrieval",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("retrieval module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      const env = deps.env ?? process.env;
      const gateway = resolve(deps.gateway, db);
      const gate =
        deps.gate === undefined ? allowAllPluginGate : resolve(deps.gate, db);
      const searchTimeoutRaw = Number(env.SEARCH_STATEMENT_TIMEOUT_MS);
      const search = new PostgresPassageSearch(db, {
        ...(Number.isFinite(searchTimeoutRaw) && searchTimeoutRaw > 0
          ? { statementTimeoutMs: searchTimeoutRaw }
          : {}),
      });
      const lexicon = new LexiconService(new PostgresLexiconRepository(db));
      const importer = new LexiconImportService({ lexicon, gateway });
      const envConfig = resolveRetrievalConfig(env);
      const service = new RetrievalService({
        search,
        qa: new PostgresQaSearch(db),
        acl: resolve(deps.acl, db),
        evidence: resolve(deps.evidence, db),
        expand: lexicon,
        gate,
        ...(deps.esSearch === undefined
          ? {}
          : { esSearch: resolve(deps.esSearch, db) }),
        ...(deps.graph === undefined ? {} : { graph: resolve(deps.graph, db) }),
        ...(deps.storage === undefined
          ? {}
          : { assets: createIrAssetResolver({ db, storage: deps.storage }) }),
        config: {
          ...envConfig,
          ...deps.config,
          intentWeights: mergeIntentWeights(envConfig.intentWeights, deps.config?.intentWeights),
        },
        onQuery: async ({ input, output }) => {
          try {
            await withTransaction(db, async (trx) => {
              await writeAuditLog(trx, {
                orgId: input.orgId,
                namespaceId: input.namespaceId,
                actorId: input.aclSubject.type === "user" ? input.aclSubject.id : null,
                action: "retrieval.query",
                resourceType: "namespace",
                resourceId: input.namespaceId,
                after: {
                  mode: output.mode,
                  requested_mode: input.mode ?? null,
                  top_k: input.topK ?? null,
                  include_evidence: input.includeEvidence ?? null,
                  namespace_id: input.namespaceId,
                  subject_type: input.aclSubject.type,
                  subject_id: input.aclSubject.id,
                  result_count: output.items.length,
                  degraded: output.degraded,
                  took_ms: output.tookMs,
                  query_sha256: createHash("sha256").update(input.query).digest("hex"),
                  query_length: input.query.length,
                },
                decision: { allowed: true, result_count: output.items.length },
              });
            });
          } catch (error) {
            context.logger.warn({ err: error }, "retrieval audit failed");
          }
        },
        embedder: {
          async embed({ orgId, query }) {
            const profile = await gateway.primaryProfile(orgId, "embedding");
            if (profile === undefined) {
              return null;
            }
            const result = await gateway.embed({
              orgId,
              profileId: profile.id,
              texts: [query],
            });
            const vector = result.vectors[0];
            return vector === null || vector === undefined
              ? null
              : { profileId: profile.id, vector };
          },
        },
        reranker: {
          async rerank({ orgId, query, documents }) {
            const profile = await gateway.primaryProfile(orgId, "rerank");
            if (profile === undefined) {
              return null;
            }
            return gateway.rerank({
              orgId,
              profileId: profile.id,
              query,
              documents,
              topN: documents.length,
            });
          },
        },
      });

      deps.onService?.(service);

      registerLexiconRoutes(app, {
        service: lexicon,
        importer,
        readFile: (fileName, body) =>
          readImportText(fileName, body, { errorPrefix: "lexicon_import" }),
        authenticator: resolve(deps.authenticator, db),
        spaces: resolve(deps.spaces, db),
        authorizer: resolve(deps.authorizer, db),
        gate,
      });

      registerRetrievalRoutes(app, {
        service,
        authenticator: resolve(deps.authenticator, db),
        spaces: resolve(deps.spaces, db),
        token: deps.token ?? env.INTERNAL_API_TOKEN ?? "",
      });

      app.healthChecks.push(async () => {
        const status = await search.vectorAvailable();
        return { retrieval: { vector: status.enabled, reason: status.reason } };
      });
      void search
        .vectorAvailable()
        .then((status) => {
          if (!status.enabled) {
            context.logger.warn(
              { reason: status.reason },
              `retrieval degraded to lexical-only: ${status.reason}`,
            );
          }
        })
        .catch(() => undefined);
    },
  };
}

function resolve<T>(value: Resolvable<T>, db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}
