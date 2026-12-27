import {
  ontologyUpgradeAcceptSchema,
  ontologyUpgradeRollbackSchema,
  type OntologyGraphViewResponse,
  type OntologyItemSourceDto,
  type OntologyUpgradePreviewResponse,
} from "@corekg/contracts";
import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { AclAction } from "@corekg/shared";
import type { EovBindingService } from "../application/eov-binding-service.js";
import type { EovGraphView, UpgradeImpact } from "../application/graph-binding-ports.js";
import type { GraphService } from "../application/graph-service.js";
import type { KnowledgeGraph } from "../domain/graph.js";
import type { OntologyItemSource } from "../domain/ontology-resolution.js";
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

  app.get("/v3/graphs/:id/ontology-view", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "read");
    return viewResponse(await deps.binding.view(graph.id));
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
/** Bound EOV + provenance + history as public snake_case DTOs (task 2.2). */
function viewResponse(view: EovGraphView): OntologyGraphViewResponse {
  const sourceDto = (source: OntologyItemSource): OntologyItemSourceDto => {
    const label = view.sourceLabels.get(source.ontologyVersionId);
    if (label === undefined) {
      throw new AppError("internal_error", 500, "ontology source version has no public id");
    }
    return {
      layer: source.layer,
      version: source.version,
      ontology_public_id: label.ontologyPublicId,
      // The graph-local layer has no family, whatever the label row carries.
      family_public_id: source.familyId === null ? null : label.familyPublicId,
    };
  };
  return {
    current: {
      eov_public_id: view.eovPublicId,
      content_hash: view.contentHash,
      schema_version: view.resolvedView.schemaVersion,
      created_at: view.createdAt.toISOString(),
      members: view.members.map((member) => ({
        layer: member.layer,
        version: member.version,
        ontology_public_id: member.ontologyPublicId,
        family_public_id: member.familyPublicId,
      })),
      classes: view.resolvedView.classes.map((cls) => ({
        key: cls.key,
        name: cls.name,
        description: cls.description,
        parent_key: cls.parentKey,
        deprecated: cls.deprecated,
        inherited: cls.inherited,
        source: sourceDto(cls.source),
        properties: cls.properties.map((property) => ({
          key: property.key,
          name: property.name,
          type: property.type,
          required: property.required,
          enum_values: property.enumValues,
          is_identifier: property.isIdentifier,
          source: sourceDto(property.source),
        })),
      })),
      relations: view.resolvedView.relations.map((relation) => ({
        key: relation.key,
        name: relation.name,
        subject_class_key: relation.subjectClassKey,
        object_class_key: relation.objectClassKey,
        match_weight: relation.matchWeight,
        excludes_matching: relation.excludesMatching,
        inherited: relation.inherited,
        source: sourceDto(relation.source),
      })),
      rules: view.resolvedView.rules.map((rule) => ({
        id: rule.id,
        severity: rule.severity,
        rule: rule.rule,
        inherited: rule.inherited,
        source: sourceDto(rule.source),
      })),
    },
    history: view.history.map((entry) => ({
      change_kind: entry.changeKind,
      from_eov_public_id: entry.fromEovPublicId,
      to_eov_public_id: entry.toEovPublicId,
      reason: entry.reason,
      created_at: entry.createdAt.toISOString(),
    })),
  };
}
