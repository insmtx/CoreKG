import { AppError, type AppServer } from "@corekg/framework";
import type { ResolutionService } from "../application/resolution-service.js";
import {
  parseBody,
  queryLimit,
  queryString,
  resolveSpace,
  type Authenticator,
  type SpaceDirectory,
} from "./http.js";
import { decisionBody, splitBody } from "./schemas.js";

export interface ResolutionRouteDeps {
  resolutions: ResolutionService;
  authenticator: Authenticator;
  spaces: SpaceDirectory;
}

export function registerResolutionRoutes(app: AppServer, deps: ResolutionRouteDeps): void {
  app.get(
    "/v3/resolutions/candidates",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const spacePublicId = queryString(request, "space_id");
      if (spacePublicId === undefined) {
        throw new AppError("invalid_argument", 400, "space_id is required");
      }
      const spaceId = await resolveSpace(deps.spaces, caller.orgId, spacePublicId);
      const limit = queryLimit(request);
      const items = await deps.resolutions.candidates({
        orgId: caller.orgId,
        spaceId,
        ...(limit === undefined ? {} : { limit }),
      });
      return {
        items: items.map((candidate) => ({
          public_id: candidate.publicId,
          entity_a: candidate.entityA,
          entity_b: candidate.entityB,
          score: candidate.score,
          method: candidate.method,
          status: candidate.status,
        })),
        nextCursor: null,
      };
    },
  );

  app.post(
    "/v3/resolutions/:id/merge",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const body = parseBody(decisionBody, request.body);
      const { id } = request.params as { id: string };
      await deps.resolutions.merge({
        orgId: caller.orgId,
        candidatePublicId: id,
        actorId: caller.userId,
        reason: body.reason,
      });
      return { ok: true };
    },
  );

  app.post(
    "/v3/resolutions/:id/reject",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const body = parseBody(decisionBody, request.body);
      const { id } = request.params as { id: string };
      await deps.resolutions.reject({
        orgId: caller.orgId,
        candidatePublicId: id,
        actorId: caller.userId,
        reason: body.reason,
      });
      return { ok: true };
    },
  );

  app.post(
    "/v3/entities/:id/split",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const body = parseBody(splitBody, request.body);
      const { id } = request.params as { id: string };
      await deps.resolutions.split({
        orgId: caller.orgId,
        sourcePublicId: id,
        names: body.names,
        actorId: caller.userId,
        reason: body.reason,
      });
      return { ok: true };
    },
  );
}
