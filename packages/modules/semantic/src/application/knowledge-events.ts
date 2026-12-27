import { createId, getRequestContext } from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import type { Id } from "@corekg/shared";
import type { RevisionChangeKind } from "../domain/revisions.js";

// Outbox envelopes for knowledge write paths. Payloads carry ids, version
// and change_kind only — never the content (contracts registry).

/** Minimal aggregate identity; full domain objects satisfy it structurally. */
export interface KnowledgeIdentity {
  id: Id;
  orgId: Id;
  namespaceId: Id;
  version: number;
}

function envelope(
  eventType: string,
  aggregateType: "entity" | "relation" | "fact" | "event",
  target: KnowledgeIdentity,
  payload: Record<string, unknown>,
): EventEnvelope {
  return {
    event_id: createId(),
    event_type: eventType,
    event_version: 1,
    aggregate_type: aggregateType,
    aggregate_id: String(target.id),
    aggregate_version: target.version,
    org_id: String(target.orgId),
    namespace_id: String(target.namespaceId),
    occurred_at: new Date().toISOString(),
    trace_id: getRequestContext()?.traceId ?? createId(),
    payload,
  };
}

export function entityCreatedEvent(entity: KnowledgeIdentity): EventEnvelope {
  return envelope("entity.created", "entity", entity, { entity_id: String(entity.id) });
}

export function entityUpdatedEvent(entity: KnowledgeIdentity): EventEnvelope {
  return envelope("entity.updated", "entity", entity, { entity_id: String(entity.id) });
}

export function entityDeletedEvent(entity: KnowledgeIdentity): EventEnvelope {
  return envelope("entity.deleted", "entity", entity, { entity_id: String(entity.id) });
}

export function relationCreatedEvent(relation: KnowledgeIdentity): EventEnvelope {
  return envelope("relation.created", "relation", relation, { relation_id: String(relation.id) });
}

export function relationUpdatedEvent(relation: KnowledgeIdentity): EventEnvelope {
  return envelope("relation.updated", "relation", relation, { relation_id: String(relation.id) });
}

export function relationDeletedEvent(relation: KnowledgeIdentity): EventEnvelope {
  return envelope("relation.deleted", "relation", relation, { relation_id: String(relation.id) });
}

export function factProposedEvent(fact: KnowledgeIdentity): EventEnvelope {
  return envelope("fact.proposed", "fact", fact, { fact_id: String(fact.id) });
}

export function factUpdatedEvent(fact: KnowledgeIdentity, changeKind: RevisionChangeKind): EventEnvelope {
  return envelope("fact.updated", "fact", fact, {
    fact_id: String(fact.id),
    version: fact.version,
    change_kind: changeKind,
  });
}

export function factDeprecatedEvent(fact: KnowledgeIdentity): EventEnvelope {
  return envelope("fact.deprecated", "fact", fact, { fact_id: String(fact.id) });
}

export function factPublishedEvent(fact: KnowledgeIdentity): EventEnvelope {
  return envelope("fact.published", "fact", fact, { fact_id: String(fact.id) });
}

export function eventCreatedEvent(event: KnowledgeIdentity): EventEnvelope {
  return envelope("event.created", "event", event, { event_id: String(event.id) });
}

export function eventUpdatedEvent(
  event: KnowledgeIdentity,
  changeKind: RevisionChangeKind,
): EventEnvelope {
  return envelope("event.updated", "event", event, {
    event_id: String(event.id),
    version: event.version,
    change_kind: changeKind,
  });
}

export function eventDeprecatedEvent(event: KnowledgeIdentity): EventEnvelope {
  return envelope("event.deprecated", "event", event, { event_id: String(event.id) });
}

export function eventPublishedEvent(event: KnowledgeIdentity): EventEnvelope {
  return envelope("event.published", "event", event, { event_id: String(event.id) });
}