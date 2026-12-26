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
import { createFactBody } from "./schemas.js";
import { factConflictResponse, factResponse } from "./serializers.js";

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
    const page = await deps.facts.list(ctx, {
      ...(subjectId === undefined ? {} : { subjectId }),
      ...(predicate === undefined ? {} : { predicate }),
      ...(asOf === undefined ? {} : { asOf }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { items: page.items.map(factResponse), nextCursor: page.nextCursor };
  });
}
