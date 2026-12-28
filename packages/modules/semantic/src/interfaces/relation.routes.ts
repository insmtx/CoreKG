import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { EntityService } from "../application/entity-service.js";
import type { RelationService } from "../application/relation-service.js";
import {
  bodyNamespaceId,
  deleteReason,
  issueGraphReadContext,
  parseBody,
  pathParam,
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
import { createRelationBody } from "./schemas.js";
import { relationResponse } from "./serializers.js";

export interface RelationRouteDeps {
  relations: RelationService;
  entities: EntityService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  authority: GraphReadContextAuthority;
  namespaceDirectory: NamespaceDirectory;
  gate?: NamespacePluginGate;
}

export function registerRelationRoutes(app: AppServer, deps: RelationRouteDeps): void {
  const gate = deps.gate ?? allowAllPluginGate;
  app.post("/v3/relations", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(createRelationBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const namespaceId = await resolveNamespace(
      deps.namespaceDirectory,
      caller.orgId,
      bodyNamespaceId(body),
    );
    await requireNamespace(deps.authorizer, caller, namespaceId, "write");
    await gate.requireEnabled(namespaceId, "semantic.graph");
    const subject = await deps.entities.get(caller.orgId, body.subject_id);
    const object = await deps.entities.get(caller.orgId, body.object_id);
    const relation = await deps.relations.create({
      orgId: caller.orgId,
      namespaceId,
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
    const asOf = queryDate(request, "as_of");
    const cursor = queryString(request, "cursor");
    const limit = queryLimit(request);
    const page = await deps.relations.list(ctx, {
      ...(subjectId === undefined ? {} : { subjectId }),
      ...(asOf === undefined ? {} : { asOf }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { items: page.items.map(relationResponse), nextCursor: page.nextCursor };
  });

  app.delete("/v3/relations/:id", { preHandler: deps.authenticator.authenticate }, async (request, reply) => {
    const caller = deps.authenticator.principalOf(request);
    const publicId = pathParam(request, "id");
    const relation = await deps.relations.getForWrite(caller.orgId, publicId);
    await requireNamespace(deps.authorizer, caller, relation.namespaceId, "write");
    await gate.requireEnabled(relation.namespaceId, "semantic.graph");
    await deps.relations.delete({
      orgId: caller.orgId,
      namespaceId: relation.namespaceId,
      publicId,
      actorId: caller.userId,
      actorType: caller.kind,
      reason: deleteReason(request),
    });
    return reply.code(204).send();
  });
}
