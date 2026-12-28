import {
  allowAllPluginGate,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { GraphConflictService } from "../application/graph-conflict-service.js";
import type { GraphService } from "../application/graph-service.js";
import type { GraphTemporalService } from "../application/graph-temporal-service.js";
import {
  issueGraphReadContext,
  parseBody,
  pathParam,
  queryDate,
  queryLimit,
  requireNamespace,
  type Authenticator,
  type Authorizer,
} from "./http.js";
import { resolveConflictBody } from "./schemas.js";
import {
  eventRevisionResponse,
  factConflictResponse,
  factRevisionResponse,
  graphEvidenceResponse,
  publishRecordResponse,
  relationConflictResponse,
  relationResponse,
} from "./serializers.js";

export interface RevisionRouteDeps {
  graphs: GraphService;
  temporal: GraphTemporalService;
  conflicts: GraphConflictService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  authority: GraphReadContextAuthority;
  gate?: NamespacePluginGate;
}

/** Timeline and conflict-center routes (design §6.5). */
export function registerRevisionRoutes(app: AppServer, deps: RevisionRouteDeps): void {
  const gate = deps.gate ?? allowAllPluginGate;
  const { authenticate, principalOf } = deps.authenticator;

  const load = async (request: Parameters<typeof principalOf>[0]) => {
    const caller = principalOf(request);
    const graph = await deps.graphs.get(caller.orgId, pathParam(request, "id"));
    const ctx = await issueGraphReadContext(deps.authority, caller, graph.namespaceId);
    return { caller, graph, ctx };
  };

  app.get(
    "/v3/graphs/:id/nodes/:nodeId/timeline",
    { preHandler: authenticate },
    async (request) => {
      const { graph, ctx } = await load(request);
      const asOf = queryDate(request, "as_of");
      const recordedAsOf = queryDate(request, "recorded_as_of");
      const timeline = await deps.temporal.timeline(ctx, graph.publicId, pathParam(request, "nodeId"), {
        ...(asOf === undefined ? {} : { asOf }),
        ...(recordedAsOf === undefined ? {} : { recordedAsOf }),
      });
      return {
        facts: timeline.facts.map(factRevisionResponse),
        events: timeline.events.map(eventRevisionResponse),
        // Relations are current-only: relation revision history is out of scope.
        outgoing: timeline.outgoing.map(relationResponse),
        incoming: timeline.incoming.map(relationResponse),
      };
    },
  );

  app.get("/v3/graphs/:id/conflicts", { preHandler: authenticate }, async (request) => {
    const { graph, ctx } = await load(request);
    const limit = queryLimit(request);
    const center = await deps.conflicts.center(ctx, graph.publicId, {
      ...(limit === undefined ? {} : { limit }),
    });
    return {
      fact_pairs: center.factPairs.map(factConflictResponse),
      relation_pairs: center.relationPairs.map(relationConflictResponse),
      evidence: center.evidence.map(graphEvidenceResponse),
      records: center.records.map(publishRecordResponse),
    };
  });

  app.post("/v3/graphs/:id/conflicts/resolve", { preHandler: authenticate }, async (request) => {
    const body = parseBody(resolveConflictBody, request.body);
    const { caller, graph } = await load(request);
    await requireNamespace(deps.authorizer, caller, graph.namespaceId, "write");
    await gate.requireEnabled(graph.namespaceId, "semantic.graph");
    const result = await deps.conflicts.resolve({
      orgId: caller.orgId,
      namespaceId: graph.namespaceId,
      factA: body.fact_a,
      factB: body.fact_b,
      action: body.action,
      actorId: caller.userId,
      ...(body.reason === undefined ? {} : { reason: body.reason }),
    });
    return {
      action: result.action,
      applied: result.applied,
      facts: result.facts.map((fact) => ({
        public_id: fact.publicId,
        status: fact.status,
        version: fact.version,
      })),
    };
  });
}