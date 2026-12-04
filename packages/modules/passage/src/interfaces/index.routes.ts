import { timingSafeEqual } from "node:crypto";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { PassageIndexEnqueuer } from "../application/index-enqueuer.js";
import type { PassageService } from "../application/passage-service.js";

export interface IndexRouteDeps {
  service: PassageService;
  enqueuer: PassageIndexEnqueuer;
  token: string;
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
      return deps.service.buildVersion({ versionId: parsed, actorId });
    },
  );

  app.post("/internal/v3/index/reembed", { preHandler: internal }, async (request) => {
    const body = objectOf(request.body);
    const orgId = positiveInteger(body, "org_id");
    const profileId = positiveInteger(body, "profile_id");
    return deps.enqueuer.submitReembed({ orgId, profileId });
  });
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

function sameToken(value: string, expected: string): boolean {
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
