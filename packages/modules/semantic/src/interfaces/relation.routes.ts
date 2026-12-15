import { AppError, type AppServer } from "@corekg/framework";
import type { EntityService } from "../application/entity-service.js";
import type { RelationService } from "../application/relation-service.js";
import {
  parseBody,
  queryDate,
  queryLimit,
  queryString,
  requireSpace,
  resolveSpace,
  type Authenticator,
  type Authorizer,
  type SpaceDirectory,
} from "./http.js";
import { createRelationBody } from "./schemas.js";
import { relationResponse } from "./serializers.js";

export interface RelationRouteDeps {
  relations: RelationService;
  entities: EntityService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  spaces: SpaceDirectory;
}

export function registerRelationRoutes(app: AppServer, deps: RelationRouteDeps): void {
  app.post("/v3/relations", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(createRelationBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const spaceId = await resolveSpace(deps.spaces, caller.orgId, body.space_id);
    await requireSpace(deps.authorizer, caller, spaceId, "write");
    const subject = await deps.entities.get(caller.orgId, body.subject_id);
    const object = await deps.entities.get(caller.orgId, body.object_id);
    const relation = await deps.relations.create({
      orgId: caller.orgId,
      spaceId,
      subjectId: subject.id,
      relationType: body.type,
      objectId: object.id,
      createdBy: caller.userId,
      ...(body.properties === undefined ? {} : { properties: body.properties }),
      ...(body.valid_from === undefined ? {} : { validFrom: body.valid_from }),
      ...(body.valid_to === undefined ? {} : { validTo: body.valid_to }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      ...(body.confidence === undefined ? {} : { confidence: body.confidence }),
    });
    return relationResponse(relation);
  });

  app.get("/v3/relations", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const caller = deps.authenticator.principalOf(request);
    const spacePublicId = queryString(request, "space_id");
    if (spacePublicId === undefined) {
      throw new AppError("invalid_argument", 400, "space_id is required");
    }
    const spaceId = await resolveSpace(deps.spaces, caller.orgId, spacePublicId);
    await requireSpace(deps.authorizer, caller, spaceId, "read");
    const subjectPublicId = queryString(request, "subject_id");
    const subjectId =
      subjectPublicId === undefined
        ? undefined
        : (await deps.entities.get(caller.orgId, subjectPublicId)).id;
    const asOf = queryDate(request, "as_of");
    const cursor = queryString(request, "cursor");
    const limit = queryLimit(request);
    const page = await deps.relations.list({
      orgId: caller.orgId,
      spaceId,
      ...(subjectId === undefined ? {} : { subjectId }),
      ...(asOf === undefined ? {} : { asOf }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { items: page.items.map(relationResponse), nextCursor: page.nextCursor };
  });
}
