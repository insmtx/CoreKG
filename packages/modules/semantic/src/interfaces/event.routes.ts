import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { EntityService } from "../application/entity-service.js";
import type { EventService } from "../application/event-service.js";
import {
  bodyNamespaceId,
  issueGraphReadContext,
  parseBody,
  queryDate,
  queryLimit,
  queryNamespacePublicId,
  queryString,
  requireNamespace,
  resolveNamespace,
  type Authenticator,
  type Authorizer,
  type NamespaceDirectory,
} from "./http.js";
import { createEventBody } from "./schemas.js";
import { eventResponse } from "./serializers.js";

export interface EventRouteDeps {
  events: EventService;
  entities: EntityService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  authority: GraphReadContextAuthority;
  namespaceDirectory: NamespaceDirectory;
  gate?: NamespacePluginGate;
}

export function registerEventRoutes(app: AppServer, deps: EventRouteDeps): void {
  const gate = deps.gate ?? allowAllPluginGate;
  app.post("/v3/events", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(createEventBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const namespaceId = await resolveNamespace(
      deps.namespaceDirectory,
      caller.orgId,
      bodyNamespaceId(body),
    );
    await requireNamespace(deps.authorizer, caller, namespaceId, "write");
    await gate.requireEnabled(namespaceId, "semantic.graph");
    const subject = await deps.entities.get(caller.orgId, body.subject_id);
    const event = await deps.events.create({
      orgId: caller.orgId,
      namespaceId,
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
    const namespacePublicId = queryNamespacePublicId(request);
    if (namespacePublicId === undefined) {
      throw new AppError("invalid_argument", 400, "namespace_id is required");
    }
    const namespaceId = await resolveNamespace(deps.namespaceDirectory, caller.orgId, namespacePublicId);
    const ctx = await issueGraphReadContext(deps.authority, caller, namespaceId);
    const subjectPublicId = queryString(request, "subject_id");
    const subjectId =
      subjectPublicId === undefined
        ? undefined
        : (await deps.entities.getForRead(ctx, subjectPublicId)).id;
    const from = queryDate(request, "from");
    const to = queryDate(request, "to");
    const cursor = queryString(request, "cursor");
    const limit = queryLimit(request);
    const page = await deps.events.list(ctx, {
      ...(subjectId === undefined ? {} : { subjectId }),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { items: page.items.map(eventResponse), nextCursor: page.nextCursor };
  });
}
