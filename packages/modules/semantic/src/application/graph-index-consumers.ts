import {
  allowAllPluginGate,
  type ConsumerRegistry,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { GraphIndexEnqueuer } from "./graph-index-enqueuer.js";
import type { GraphSearchKind } from "./graph-search-port.js";

export interface GraphIndexRelationEndpoints {
  relationEndpoints(input: {
    orgId: Id;
    namespaceId: Id;
    relationId: Id;
  }): Promise<{ subjectId: Id; objectId: Id } | undefined>;
}

function internalId(value: unknown, eventType: string, field: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`${eventType} missing ${field}`);
  }
  return id;
}

/**
 * Entity/relation/fact/event lifecycle changes enqueue derived vector index
 * jobs. The consumer only submits; the job re-reads authoritative state, so
 * duplicate or out-of-order delivery is safe. Relation events also refresh
 * both endpoint entities (their embedding text names the relation peer).
 */
export function registerGraphIndexConsumers(
  registry: ConsumerRegistry,
  deps: {
    enqueue: GraphIndexEnqueuer;
    relations: GraphIndexRelationEndpoints;
    gate?: NamespacePluginGate;
  },
): void {
  const gate = deps.gate ?? allowAllPluginGate;
  const enabled = (namespaceId: Id) => gate.isEnabled(namespaceId, "semantic.graph");
  const submit = async (
    event: { org_id: string; namespace_id: string; aggregate_version: number },
    eventType: string,
    targetType: GraphSearchKind,
    targetId: Id,
  ): Promise<void> => {
    const orgId = internalId(event.org_id, eventType, "org_id");
    const namespaceId = internalId(event.namespace_id, eventType, "namespace_id");
    if (!(await enabled(namespaceId))) return;
    await deps.enqueue.submit({ orgId, namespaceId, targetType, targetId, version: event.aggregate_version });
  };

  for (const eventType of ["entity.created", "entity.updated", "entity.deleted"] as const) {
    registry.register(eventType, "graph-index", async (event) => {
      const payload = event.payload as { entity_id?: string };
      const entityId = internalId(payload.entity_id, eventType, "entity_id");
      await submit(event, eventType, "entity", entityId);
    });
  }

  registry.register("entity.merged", "graph-index", async (event) => {
    const payload = event.payload as { source_entity_id?: string; target_entity_id?: string };
    const sourceId = internalId(payload.source_entity_id, "entity.merged", "source_entity_id");
    const targetId = internalId(payload.target_entity_id, "entity.merged", "target_entity_id");
    // The job invalidates the merged loser and refreshes the canonical winner.
    await submit(event, "entity.merged", "entity", sourceId);
    await submit(event, "entity.merged", "entity", targetId);
  });

  for (const eventType of ["relation.created", "relation.updated", "relation.deleted"] as const) {
    registry.register(eventType, "graph-index", async (event) => {
      const payload = event.payload as { relation_id?: string };
      const relationId = internalId(payload.relation_id, eventType, "relation_id");
      const orgId = internalId(event.org_id, eventType, "org_id");
      const namespaceId = internalId(event.namespace_id, eventType, "namespace_id");
      if (!(await enabled(namespaceId))) return;
      await submit(event, eventType, "relation", relationId);
      const endpoints = await deps.relations.relationEndpoints({ orgId, namespaceId, relationId });
      if (endpoints === undefined) return;
      await submit(event, eventType, "entity", endpoints.subjectId);
      await submit(event, eventType, "entity", endpoints.objectId);
    });
  }

  for (const eventType of ["fact.proposed", "fact.published", "fact.updated", "fact.deprecated"] as const) {
    registry.register(eventType, "graph-index", async (event) => {
      const payload = event.payload as { fact_id?: string };
      const factId = internalId(payload.fact_id, eventType, "fact_id");
      await submit(event, eventType, "fact", factId);
    });
  }

  for (const eventType of ["event.created", "event.published", "event.updated", "event.deprecated"] as const) {
    registry.register(eventType, "graph-index", async (event) => {
      const payload = event.payload as { event_id?: string };
      const eventId = internalId(payload.event_id, eventType, "event_id");
      await submit(event, eventType, "event", eventId);
    });
  }
}
