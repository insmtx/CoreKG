import { AppError, type AppServer } from "@corekg/framework";
import type { EntityService } from "../application/entity-service.js";
import {
  parseBody,
  queryLimit,
  queryString,
  requireSpace,
  resolveSpace,
  type Authenticator,
  type Authorizer,
  type SpaceDirectory,
} from "./http.js";
import { createEntityBody } from "./schemas.js";
import { entityResponse } from "./serializers.js";

export interface EntityRouteDeps {
  entities: EntityService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  spaces: SpaceDirectory;
}

export function registerEntityRoutes(app: AppServer, deps: EntityRouteDeps): void {
  app.post("/v3/entities", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(createEntityBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const spaceId = await resolveSpace(deps.spaces, caller.orgId, body.space_id);
    await requireSpace(deps.authorizer, caller, spaceId, "write");
    const entity = await deps.entities.create({
      orgId: caller.orgId,
      spaceId,
      class: body.class,
      name: body.name,
      createdBy: caller.userId,
      ...(body.properties === undefined ? {} : { properties: body.properties }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      ...(body.confidence === undefined ? {} : { confidence: body.confidence }),
    });
    return entityResponse(entity);
  });

  app.get("/v3/entities", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const caller = deps.authenticator.principalOf(request);
    const spacePublicId = queryString(request, "space_id");
    if (spacePublicId === undefined) {
      throw new AppError("invalid_argument", 400, "space_id is required");
    }
    const spaceId = await resolveSpace(deps.spaces, caller.orgId, spacePublicId);
    await requireSpace(deps.authorizer, caller, spaceId, "read");
    const q = queryString(request, "q");
    const cursor = queryString(request, "cursor");
    const limit = queryLimit(request);
    const page = await deps.entities.list({
      orgId: caller.orgId,
      spaceId,
      ...(q === undefined ? {} : { q }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { items: page.items.map(entityResponse), nextCursor: page.nextCursor };
  });
}
