import {
  ontologyUpgradeAcceptSchema,
  ontologyUpgradeRollbackSchema,
  type OntologyUpgradePreviewResponse,
} from "@corekg/contracts";
import {
  allowAllPluginGate,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { AclAction } from "@corekg/shared";
import type { EovBindingService } from "../application/eov-binding-service.js";
import type { UpgradeImpact } from "../application/graph-binding-ports.js";
import type { GraphService } from "../application/graph-service.js";
import type { KnowledgeGraph } from "../domain/graph.js";
import { type Authenticator, type Authorizer, parseBody } from "./http.js";

export interface OntologyBindingRouteDeps {
  binding: EovBindingService;
  graphs: GraphService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  /** Capability gate for accept/rollback; the preview read stays open. */
  gate?: NamespacePluginGate;
}

/** EOV upgrade preview/accept/rollback (§6.1); outputs public ids only. */
export function registerOntologyBindingRoutes(app: AppServer, deps: OntologyBindingRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const gate = deps.gate ?? allowAllPluginGate;

  const loadGraph = async (
    request: Parameters<typeof principalOf>[0],
    action: AclAction,
  ): Promise<KnowledgeGraph> => {
    const { id } = request.params as { id: string };
    const graph = await deps.graphs.get(principalOf(request).orgId, id);
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType: "space",
      resourceId: graph.namespaceId,
      namespaceId: graph.namespaceId,
    });
    if (action !== "read") {
      await gate.requireEnabled(graph.namespaceId, "semantic.graph");
    }
    return graph;
  };

  app.get("/v3/graphs/:id/ontology-upgrades", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "read");
    return previewResponse(await deps.binding.previewUpgrade(graph.id));
  });

  app.post(
    "/v3/graphs/:id/ontology-upgrades/accept",
    { preHandler: authenticate },
    async (request) => {
      const graph = await loadGraph(request, "write");
      const body = parseBody(ontologyUpgradeAcceptSchema, request.body);
      const result = await deps.binding.acceptUpgrade({
        graphId: graph.id,
        actorId: principalOf(request).userId,
        ...(body.candidate_hash === undefined ? {} : { candidateHash: body.candidate_hash }),
        ...(body.reason === undefined ? {} : { reason: body.reason }),
      });
      return { eov_public_id: result.eovPublicId, change_kind: "upgrade" };
    },
  );

  app.post(
    "/v3/graphs/:id/ontology-upgrades/rollback",
    { preHandler: authenticate },
    async (request) => {
      const graph = await loadGraph(request, "write");
      const body = parseBody(ontologyUpgradeRollbackSchema, request.body);
      const result = await deps.binding.rollback({
        graphId: graph.id,
        targetEovPublicId: body.target_eov_public_id,
        actorId: principalOf(request).userId,
        ...(body.reason === undefined ? {} : { reason: body.reason }),
      });
      return { eov_public_id: result.eovPublicId, change_kind: "rollback" };
    },
  );
}

function previewResponse(impact: UpgradeImpact): OntologyUpgradePreviewResponse {
  return {
    upgrade_available: impact.upgradeAvailable,
    current_hash: impact.currentHash,
    candidate_hash: impact.candidateHash,
    members: impact.members.map((member) => ({
      layer: member.layer,
      version: member.version,
      ontology_public_id: member.ontologyPublicId,
    })),
    affected: {
      entity_count: impact.affected.entityCount,
      relation_count: impact.affected.relationCount,
      fact_count: impact.affected.factCount,
      event_count: impact.affected.eventCount,
      samples: impact.affected.samples,
    },
    blockers: impact.blockers,
    blocked: impact.blocked,
  };
}