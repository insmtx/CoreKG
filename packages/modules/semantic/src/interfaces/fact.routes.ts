import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { EntityService } from "../application/entity-service.js";
import type { FactService } from "../application/fact-service.js";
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
import { createFactBody, deprecateKnowledgeBody, updateFactBody } from "./schemas.js";
import {
  factConflictResponse,
  factResponse,
  factRevisionResponse,
  graphEvidenceResponse,
  sourceCandidateResponse,
} from "./serializers.js";

export interface FactRouteDeps {
  facts: FactService;
  entities: EntityService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  authority: GraphReadContextAuthority;
  namespaceDirectory: NamespaceDirectory;
  gate?: NamespacePluginGate;
}

export function registerFactRoutes(app: AppServer, deps: FactRouteDeps): void {
  const gate = deps.gate ?? allowAllPluginGate;
  app.get("/v3/facts/conflicts", { preHandler: deps.authenticator.authenticate }, async (request) => {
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
    const limit = queryLimit(request);
    const conflicts = await deps.facts.conflicts(ctx, {
      ...(subjectId === undefined ? {} : { subjectId }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { items: conflicts.map(factConflictResponse) };
  });

  app.post("/v3/facts", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(createFactBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const namespaceId = await resolveNamespace(
      deps.namespaceDirectory,
      caller.orgId,
      bodyNamespaceId(body),
    );
    await requireNamespace(deps.authorizer, caller, namespaceId, "write");
    await gate.requireEnabled(namespaceId, "semantic.graph");
    const subject = await deps.entities.get(caller.orgId, body.subject_id);
    const fact = await deps.facts.create({
      orgId: caller.orgId,
      namespaceId,
      subjectId: subject.id,
      predicate: body.predicate,
      value: body.value,
      createdBy: caller.userId,
      ...(body.valid_from === undefined ? {} : { validFrom: body.valid_from }),
      ...(body.valid_to === undefined ? {} : { validTo: body.valid_to }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      ...(body.confidence === undefined ? {} : { confidence: body.confidence }),
    });
    return factResponse(fact);
  });

  app.get("/v3/facts", { preHandler: deps.authenticator.authenticate }, async (request) => {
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
    const predicate = queryString(request, "predicate");
    const cursor = queryString(request, "cursor");
    const limit = queryLimit(request);
    const includeDeprecated = queryBool(request, "include_deprecated") ?? false;
    // revisions=true switches the list to the revision store; recorded_as_of
    // selects the cognition of that instant (design §6.4).
    if (queryBool(request, "revisions") === true) {
      const recordedAsOf = queryDate(request, "recorded_as_of");
      const page = await deps.facts.listRevisions(ctx, {
        ...(subjectId === undefined ? {} : { subjectId }),
        ...(predicate === undefined ? {} : { predicate }),
        ...(asOf === undefined ? {} : { asOf }),
        ...(recordedAsOf === undefined ? {} : { recordedAsOf }),
        history: true,
        includeDeprecated,
        ...(cursor === undefined ? {} : { cursor }),
        ...(limit === undefined ? {} : { limit }),
      });
      return { items: page.items.map(factRevisionResponse), nextCursor: page.nextCursor };
    }
    const page = await deps.facts.list(ctx, {
      ...(subjectId === undefined ? {} : { subjectId }),
      ...(predicate === undefined ? {} : { predicate }),
      ...(asOf === undefined ? {} : { asOf }),
      includeDeprecated,
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { items: page.items.map(factResponse), nextCursor: page.nextCursor };
  });

  app.get("/v3/facts/:id", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const caller = deps.authenticator.principalOf(request);
    const namespacePublicId = queryNamespacePublicId(request);
    if (namespacePublicId === undefined) {
      throw new AppError("invalid_argument", 400, "namespace_id is required");
    }
    const namespaceId = await resolveNamespace(deps.namespaceDirectory, caller.orgId, namespacePublicId);
    const ctx = await issueGraphReadContext(deps.authority, caller, namespaceId);
    const detail = await deps.facts.get(ctx, pathParam(request, "id"));
    return {
      fact: factResponse(detail.fact),
      evidence: detail.evidence.map(graphEvidenceResponse),
      source_candidates: detail.sourceCandidates.map(sourceCandidateResponse),
    };
  });

  app.get("/v3/facts/:id/revisions", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const caller = deps.authenticator.principalOf(request);
    const namespacePublicId = queryNamespacePublicId(request);
    if (namespacePublicId === undefined) {
      throw new AppError("invalid_argument", 400, "namespace_id is required");
    }
    const namespaceId = await resolveNamespace(deps.namespaceDirectory, caller.orgId, namespacePublicId);
    const ctx = await issueGraphReadContext(deps.authority, caller, namespaceId);
    const asOf = queryDate(request, "as_of");
    const recordedAsOf = queryDate(request, "recorded_as_of");
    const items = await deps.facts.revisions(ctx, pathParam(request, "id"), {
      ...(asOf === undefined ? {} : { asOf }),
      ...(recordedAsOf === undefined ? {} : { recordedAsOf }),
    });
    return { items: items.map(factRevisionResponse) };
  });

  app.patch("/v3/facts/:id", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(updateFactBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const namespaceId = await resolveNamespace(
      deps.namespaceDirectory,
      caller.orgId,
      bodyNamespaceId(body),
    );
    await requireNamespace(deps.authorizer, caller, namespaceId, "write");
    await gate.requireEnabled(namespaceId, "semantic.graph");
    const fact = await deps.facts.update({
      orgId: caller.orgId,
      namespaceId,
      publicId: pathParam(request, "id"),
      version: body.version,
      updatedBy: caller.userId,
      actorType: caller.kind,
      ...(body.value === undefined ? {} : { value: body.value }),
      ...(body.valid_from === undefined ? {} : { validFrom: body.valid_from }),
      ...(body.valid_to === undefined ? {} : { validTo: body.valid_to }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      ...(body.confidence === undefined ? {} : { confidence: body.confidence }),
      ...(body.reason === undefined ? {} : { reason: body.reason }),
    });
    return factResponse(fact);
  });

  app.post("/v3/facts/:id/deprecate", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(deprecateKnowledgeBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const namespaceId = await resolveNamespace(
      deps.namespaceDirectory,
      caller.orgId,
      bodyNamespaceId(body),
    );
    await requireNamespace(deps.authorizer, caller, namespaceId, "write");
    await gate.requireEnabled(namespaceId, "semantic.graph");
    const fact = await deps.facts.deprecate({
      orgId: caller.orgId,
      namespaceId,
      publicId: pathParam(request, "id"),
      reason: body.reason,
      updatedBy: caller.userId,
      actorType: caller.kind,
      ...(body.version === undefined ? {} : { version: body.version }),
    });
    return factResponse(fact);
  });

  app.delete("/v3/facts/:id", { preHandler: deps.authenticator.authenticate }, async (request, reply) => {
    const caller = deps.authenticator.principalOf(request);
    const publicId = pathParam(request, "id");
    const fact = await deps.facts.getForWrite(caller.orgId, publicId);
    await requireNamespace(deps.authorizer, caller, fact.namespaceId, "write");
    await gate.requireEnabled(fact.namespaceId, "semantic.graph");
    await deps.facts.delete({
      orgId: caller.orgId,
      namespaceId: fact.namespaceId,
      publicId,
      actorId: caller.userId,
      actorType: caller.kind,
      reason: deleteReason(request),
    });
    return reply.code(204).send();
  });
}
