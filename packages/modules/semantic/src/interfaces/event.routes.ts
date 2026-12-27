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
  deleteReason,
  issueGraphReadContext,
  parseBody,
  pathParam,
  queryBool,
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
import { createEventBody, deprecateKnowledgeBody, updateEventBody } from "./schemas.js";
import {
  eventResponse,
  eventRevisionResponse,
  graphEvidenceResponse,
  sourceCandidateResponse,
} from "./serializers.js";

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
    const asOf = queryDate(request, "as_of");
    const cursor = queryString(request, "cursor");
    const limit = queryLimit(request);
    const includeDeprecated = queryBool(request, "include_deprecated") ?? false;
    if (queryBool(request, "revisions") === true) {
      const recordedAsOf = queryDate(request, "recorded_as_of");
      const page = await deps.events.listRevisions(ctx, {
        ...(subjectId === undefined ? {} : { subjectId }),
        ...(asOf === undefined ? {} : { asOf }),
        ...(recordedAsOf === undefined ? {} : { recordedAsOf }),
        history: true,
        includeDeprecated,
        ...(cursor === undefined ? {} : { cursor }),
        ...(limit === undefined ? {} : { limit }),
      });
      return { items: page.items.map(eventRevisionResponse), nextCursor: page.nextCursor };
    }
    const page = await deps.events.list(ctx, {
      ...(subjectId === undefined ? {} : { subjectId }),
      ...(asOf === undefined ? {} : { asOf }),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      includeDeprecated,
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { items: page.items.map(eventResponse), nextCursor: page.nextCursor };
  });

  app.get("/v3/events/:id", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const caller = deps.authenticator.principalOf(request);
    const namespacePublicId = queryNamespacePublicId(request);
    if (namespacePublicId === undefined) {
      throw new AppError("invalid_argument", 400, "namespace_id is required");
    }
    const namespaceId = await resolveNamespace(deps.namespaceDirectory, caller.orgId, namespacePublicId);
    const ctx = await issueGraphReadContext(deps.authority, caller, namespaceId);
    const detail = await deps.events.get(ctx, pathParam(request, "id"));
    return {
      event: eventResponse(detail.event),
      evidence: detail.evidence.map(graphEvidenceResponse),
      source_candidates: detail.sourceCandidates.map(sourceCandidateResponse),
    };
  });

  app.get("/v3/events/:id/revisions", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const caller = deps.authenticator.principalOf(request);
    const namespacePublicId = queryNamespacePublicId(request);
    if (namespacePublicId === undefined) {
      throw new AppError("invalid_argument", 400, "namespace_id is required");
    }
    const namespaceId = await resolveNamespace(deps.namespaceDirectory, caller.orgId, namespacePublicId);
    const ctx = await issueGraphReadContext(deps.authority, caller, namespaceId);
    const asOf = queryDate(request, "as_of");
    const recordedAsOf = queryDate(request, "recorded_as_of");
    const items = await deps.events.revisions(ctx, pathParam(request, "id"), {
      ...(asOf === undefined ? {} : { asOf }),
      ...(recordedAsOf === undefined ? {} : { recordedAsOf }),
    });
    return { items: items.map(eventRevisionResponse) };
  });

  app.patch("/v3/events/:id", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(updateEventBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const namespaceId = await resolveNamespace(
      deps.namespaceDirectory,
      caller.orgId,
      bodyNamespaceId(body),
    );
    await requireNamespace(deps.authorizer, caller, namespaceId, "write");
    await gate.requireEnabled(namespaceId, "semantic.graph");
    const event = await deps.events.update({
      orgId: caller.orgId,
      namespaceId,
      publicId: pathParam(request, "id"),
      version: body.version,
      updatedBy: caller.userId,
      actorType: caller.kind,
      ...(body.event_type === undefined ? {} : { eventType: body.event_type }),
      ...(body.occurred_at === undefined ? {} : { occurredAt: body.occurred_at }),
      ...(body.properties === undefined ? {} : { properties: body.properties }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      ...(body.confidence === undefined ? {} : { confidence: body.confidence }),
      ...(body.reason === undefined ? {} : { reason: body.reason }),
    });
    return eventResponse(event);
  });

  app.post("/v3/events/:id/deprecate", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(deprecateKnowledgeBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const namespaceId = await resolveNamespace(
      deps.namespaceDirectory,
      caller.orgId,
      bodyNamespaceId(body),
    );
    await requireNamespace(deps.authorizer, caller, namespaceId, "write");
    await gate.requireEnabled(namespaceId, "semantic.graph");
    const event = await deps.events.deprecate({
      orgId: caller.orgId,
      namespaceId,
      publicId: pathParam(request, "id"),
      reason: body.reason,
      updatedBy: caller.userId,
      actorType: caller.kind,
      ...(body.version === undefined ? {} : { version: body.version }),
    });
    return eventResponse(event);
  });

  app.delete("/v3/events/:id", { preHandler: deps.authenticator.authenticate }, async (request, reply) => {
    const caller = deps.authenticator.principalOf(request);
    const publicId = pathParam(request, "id");
    const event = await deps.events.getForWrite(caller.orgId, publicId);
    await requireNamespace(deps.authorizer, caller, event.namespaceId, "write");
    await gate.requireEnabled(event.namespaceId, "semantic.graph");
    await deps.events.delete({
      orgId: caller.orgId,
      namespaceId: event.namespaceId,
      publicId,
      actorId: caller.userId,
      actorType: caller.kind,
      reason: deleteReason(request),
    });
    return reply.code(204).send();
  });
}
