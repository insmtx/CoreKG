import {
  allowAllPluginGate,
  type ConsumerRegistry,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { Id } from "@corekg/shared";

export interface ResolutionTrigger {
  entityChanged(input: { orgId: Id; namespaceId: Id; entityId: Id }): Promise<void>;
  relationChanged(input: { orgId: Id; namespaceId: Id; relationId: Id }): Promise<void>;
}

function internalId(value: unknown, eventType: string, field: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`${eventType} missing ${field}`);
  }
  return id;
}

function scope(event: { org_id: string; namespace_id: string }, eventType: string): { orgId: Id; namespaceId: Id } {
  return {
    orgId: internalId(event.org_id, eventType, "org_id"),
    namespaceId: internalId(event.namespace_id, eventType, "namespace_id"),
  };
}

/**
 * Entity/relation lifecycle changes regenerate resolution candidates for the
 * affected entities (sync layers inline, async layers via the resolve job).
 * Split-created entities arrive as `entity.created`; no split event exists yet.
 * The `relation.*` consumers are wired ahead of their producer: no module
 * publishes relation lifecycle events yet (later task, see design §状态).
 */
export function registerResolutionConsumers(
  registry: ConsumerRegistry,
  deps: { trigger: ResolutionTrigger; gate?: NamespacePluginGate },
): void {
  const gate = deps.gate ?? allowAllPluginGate;
  const enabled = (namespaceId: Id) => gate.isEnabled(namespaceId, "semantic.graph");

  for (const eventType of ["entity.created", "entity.updated"] as const) {
    registry.register(eventType, "resolution", async (event) => {
      const payload = event.payload as { entity_id?: string };
      const entityId = internalId(payload.entity_id, eventType, "entity_id");
      const { orgId, namespaceId } = scope(event, eventType);
      if (!(await enabled(namespaceId))) return;
      await deps.trigger.entityChanged({ orgId, namespaceId, entityId });
    });
  }

  registry.register("entity.merged", "resolution", async (event) => {
    const payload = event.payload as { source_entity_id?: string; target_entity_id?: string };
    const sourceId = internalId(payload.source_entity_id, "entity.merged", "source_entity_id");
    const targetId = internalId(payload.target_entity_id, "entity.merged", "target_entity_id");
    const { orgId, namespaceId } = scope(event, "entity.merged");
    if (!(await enabled(namespaceId))) return;
    await deps.trigger.entityChanged({ orgId, namespaceId, entityId: sourceId });
    await deps.trigger.entityChanged({ orgId, namespaceId, entityId: targetId });
  });

  for (const eventType of ["relation.created", "relation.updated", "relation.deleted"] as const) {
    registry.register(eventType, "resolution", async (event) => {
      const payload = event.payload as { relation_id?: string };
      const relationId = internalId(payload.relation_id, eventType, "relation_id");
      const { orgId, namespaceId } = scope(event, eventType);
      if (!(await enabled(namespaceId))) return;
      await deps.trigger.relationChanged({ orgId, namespaceId, relationId });
    });
  }
}
