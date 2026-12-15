import { AppError, type AppServer } from "@corekg/framework";
import type { EntityService } from "../application/entity-service.js";
import type { EventService } from "../application/event-service.js";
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
import { createEventBody } from "./schemas.js";
import { eventResponse } from "./serializers.js";

export interface EventRouteDeps {
  events: EventService;
  entities: EntityService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  spaces: SpaceDirectory;
}

export function registerEventRoutes(app: AppServer, deps: EventRouteDeps): void {
  app.post("/v3/events", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(createEventBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const spaceId = await resolveSpace(deps.spaces, caller.orgId, body.space_id);
    await requireSpace(deps.authorizer, caller, spaceId, "write");
    const subject = await deps.entities.get(caller.orgId, body.subject_id);
    const event = await deps.events.create({
      orgId: caller.orgId,
      spaceId,
      eventType: body.event_type,
      subjectId: subject.id,
      occurredAt: body.occurred_at,
      createdBy: caller.userId,
      ...(body.properties === undefined ? {} : { properties: body.properties }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      ...(body.confidence === undefined ? {} : { confidence: body.confidence }),
    });
    return eventResponse(event);
  });

  app.get("/v3/events", { preHandler: deps.authenticator.authenticate }, async (request) => {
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
    const from = queryDate(request, "from");
    const to = queryDate(request, "to");
    const cursor = queryString(request, "cursor");
    const limit = queryLimit(request);
    const page = await deps.events.list({
      orgId: caller.orgId,
      spaceId,
      ...(subjectId === undefined ? {} : { subjectId }),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { items: page.items.map(eventResponse), nextCursor: page.nextCursor };
  });
}
