import { timingSafeEqual } from "node:crypto";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { PassageIndexEnqueuer } from "../application/index-enqueuer.js";
import type { PassageIndexEvolutionService } from "../application/index-evolution-service.js";
import type { PassageService } from "../application/passage-service.js";
import type { ElasticsearchIndexService } from "../application/elasticsearch-index-service.js";
import { resolveChunkerStrategy } from "../application/chunker-strategy.js";

export interface IndexRouteDeps {
  service: PassageService;
  enqueuer: PassageIndexEnqueuer;
  evolution: PassageIndexEvolutionService;
  token: string;
  elasticsearch?: ElasticsearchIndexService;
}

/** Internal operations routes: manual reindex/backfill and reembed enqueue. */
export function registerIndexRoutes(app: AppServer, deps: IndexRouteDeps): void {
  const internal = async (request: FastifyRequest): Promise<void> => {
    const header = request.headers["x-internal-token"];
    const value = typeof header === "string" ? header : "";
    if (!sameToken(value, deps.token)) {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
  };

  app.post(
    "/internal/v3/index/versions/:versionId",
    { preHandler: internal },
    async (request) => {
      const { versionId } = request.params as { versionId: string };
      const parsed = Number(versionId);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new AppError("invalid_argument", 400, "version_id_invalid");
      }
      const body = objectOf(request.body);
      const actorId = body.actor_id === undefined ? 0 : Number(body.actor_id);
      if (!Number.isInteger(actorId) || actorId < 0) {
        throw new AppError("invalid_argument", 400, "actor_id_invalid");
      }
      const rawChunkerVersion = body.chunker_version ?? body.chunkerVersion;
      if (
        rawChunkerVersion !== undefined &&
        (typeof rawChunkerVersion !== "string" ||
          resolveChunkerStrategy(rawChunkerVersion) === undefined)
      ) {
        throw new AppError("invalid_argument", 400, "chunker_version_invalid");
      }
      return deps.service.buildVersion({
        versionId: parsed,
        actorId,
        ...(rawChunkerVersion === undefined
          ? {}
          : { chunkerVersion: rawChunkerVersion as string }),
      });
    },
  );

  app.get("/internal/v3/index/chunker-status", { preHandler: internal }, async (request) => {
    const query = objectOf(request.query);
    const status = await deps.evolution.status({
      ...optionalPositiveInteger(query, "org_id", "orgId"),
      ...optionalPositiveInteger(query, "namespace_id", "namespaceId"),
      ...optionalString(query, "chunker_version", "chunkerVersion"),
    });
    return {
      target_chunker_version: status.targetChunkerVersion,
      total_versions: status.totalVersions,
      stale_versions: status.staleVersions,
      by_chunker_version: status.byChunkerVersion.map((entry) => ({
        chunker_version: entry.chunkerVersion,
        versions: entry.versions,
      })),
    };
  });

  app.post("/internal/v3/index/rebuild", { preHandler: internal }, async (request) => {
    const body = objectOf(request.body);
    const result = await deps.evolution.rebuild({
      ...optionalPositiveInteger(body, "org_id", "orgId"),
      ...optionalPositiveInteger(body, "namespace_id", "namespaceId"),
      ...optionalString(body, "chunker_version", "chunkerVersion"),
      ...optionalPositiveInteger(body, "after_version_id", "afterVersionId"),
      ...optionalLimit(body),
    });
    return {
      target_chunker_version: result.targetChunkerVersion,
      scanned: result.scanned,
      enqueued: result.enqueued,
      already_queued: result.alreadyQueued,
      next_cursor: result.nextCursor,
    };
  });

  app.post("/internal/v3/index/reembed", { preHandler: internal }, async (request) => {
    const body = objectOf(request.body);
    const orgId = positiveInteger(body, "org_id");
    const profileId = positiveInteger(body, "profile_id");
    return deps.enqueuer.submitReembed({ orgId, profileId });
  });

  app.post("/internal/v3/search/reconcile", { preHandler: internal }, async (request) => {
    if (deps.elasticsearch === undefined) {
      throw new AppError("not_implemented", 501, "elasticsearch_not_configured");
    }
    const body = objectOf(request.body);
    const raw = body.namespace_id;
    const namespaceId = raw === undefined ? undefined : Number(raw);
    if (
      namespaceId !== undefined &&
      (!Number.isInteger(namespaceId) || namespaceId <= 0)
    ) {
      throw new AppError("invalid_argument", 400, "namespace_id_invalid");
    }
    return deps.elasticsearch.reconcile(
      namespaceId === undefined ? {} : { namespaceId },
    );
  });

  app.get(
    "/internal/v3/search/reconcile/status",
    { preHandler: internal },
    async () => {
      if (deps.elasticsearch === undefined) {
        throw new AppError("not_implemented", 501, "elasticsearch_not_configured");
      }
      return {
        configured: true,
        last: deps.elasticsearch.lastReconcileStatus() ?? null,
      };
    },
  );
}

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function positiveInteger(body: Record<string, unknown>, key: string): number {
  const parsed = Number(body[key]);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AppError("invalid_argument", 400, `${key}_required`);
  }
  return parsed;
}

function optionalPositiveInteger(
  source: Record<string, unknown>,
  key: string,
  field: string,
): Record<string, number> {
  const raw = source[key];
  if (raw === undefined || raw === "") {
    return {};
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AppError("invalid_argument", 400, `${key}_invalid`);
  }
  return { [field]: parsed };
}

function optionalString(
  source: Record<string, unknown>,
  key: string,
  field: string,
): Record<string, string> {
  const raw = source[key];
  if (raw === undefined || raw === "") {
    return {};
  }
  if (typeof raw !== "string") {
    throw new AppError("invalid_argument", 400, `${key}_invalid`);
  }
  return { [field]: raw };
}

function optionalLimit(body: Record<string, unknown>): Record<string, number> {
  const raw = body.limit;
  if (raw === undefined || raw === "") {
    return {};
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AppError("invalid_argument", 400, "limit_invalid");
  }
  return { limit: parsed };
}

function sameToken(value: string, expected: string): boolean {
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
