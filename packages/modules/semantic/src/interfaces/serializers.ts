import { AppError } from "@corekg/framework";
import type { Entity, EntityAlias } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { Fact } from "../domain/fact.js";
import type { KnowledgeEvent } from "../domain/event.js";
import type { KnowledgeGraph } from "../domain/graph.js";
import type { OntologyClass, OntologyProperty, OntologyRelation } from "../domain/ontology.js";
import type { GraphEvidenceView, PublishRecordView, RelationConflictPair } from "../application/graph-query-ports.js";
import type { EventRevisionView, FactRevisionView, SourceCandidateItem } from "../application/ports.js";
import type {
  EntityOperationResult,
  OperationHistoryEntry,
  RevertResult,
} from "../application/entity-operation-ports.js";
import type { ResolutionEntitySummary } from "../application/resolution-ports.js";
import { parseRevertSummary, stateDiff, type EntityOperationChange } from "../domain/entity-operations.js";

// Object ids never cross the API boundary. These mappers are the only place
// that decides what a knowledge object looks like on the wire.

export function graphResponse(graph: KnowledgeGraph): Record<string, unknown> {
  return {
    public_id: graph.publicId,
    name: graph.name,
    description: graph.description,
    status: graph.status,
    namespace_id: graph.namespacePublicId,
    ontology: { public_id: graph.ontologyPublicId, version: graph.ontologyVersion },
    prevent_self_review: graph.preventSelfReview,
    require_reviewer_role: graph.requireReviewerRole,
    created_at: graph.createdAt.toISOString(),
    updated_at: graph.updatedAt.toISOString(),
  };
}

export function tagResponse(tag: OntologyClass, properties: OntologyProperty[]): Record<string, unknown> {
  return {
    tag_id: tag.id,
    tag_name: tag.name,
    description: tag.description,
    properties: properties.map((property) => ({
      name: property.name,
      type: property.type,
      required: property.required,
    })),
  };
}

export function edgeResponse(edge: OntologyRelation): Record<string, unknown> {
  return {
    edge_id: edge.id,
    name: edge.name,
    source_tag_id: edge.subjectClassId,
    target_tag_id: edge.objectClassId,
  };
}

export function entityResponse(entity: Entity): Record<string, unknown> {
  return {
    public_id: entity.publicId,
    tag_id: entity.classId,
    class: entity.className,
    name: entity.canonicalName,
    properties: entity.properties,
    visibility: entity.visibility,
    status: entity.status,
    confidence: entity.confidence,
    merged_into: entity.mergedIntoPublicId,
    version: entity.version,
  };
}

export function aliasResponse(alias: EntityAlias): Record<string, unknown> {
  return {
    public_id: alias.publicId,
    alias: alias.alias,
    source: alias.source,
    created_at: alias.createdAt.toISOString(),
  };
}

export function relationResponse(relation: Relation): Record<string, unknown> {
  return {
    public_id: relation.publicId,
    type_id: relation.relationTypeId,
    type: relation.relationTypeName,
    subject: relation.subjectPublicId,
    object: relation.objectPublicId,
    properties: relation.properties,
    valid_from: relation.validFrom.toISOString(),
    valid_to: relation.validTo === null ? null : relation.validTo.toISOString(),
    visibility: relation.visibility,
    status: relation.status,
    version: relation.version,
  };
}

export function graphEvidenceResponse(evidence: GraphEvidenceView): Record<string, unknown> {
  return {
    public_id: evidence.publicId,
    content: evidence.content,
    page: evidence.page,
    document_id: evidence.documentPublicId,
    passage_id: evidence.passagePublicId,
    target_type: evidence.targetType,
    target_public_id: evidence.targetPublicId,
  };
}

/** Reverse candidate mapping item (contracts sourceCandidateSchema). */
export function sourceCandidateResponse(item: SourceCandidateItem): Record<string, unknown> {
  return {
    candidate_public_id: item.candidatePublicId,
    run_public_id: item.runPublicId,
    target_type: item.targetType,
    target_public_id: item.targetPublicId,
    link_kind: item.linkKind,
    publish_record_public_id: item.publishRecordPublicId,
    created_at: item.createdAt.toISOString(),
  };
}

function factValueResponse(value: Fact["value"]): { type: string; value: unknown } {
  return {
    type: value.type,
    // Time values may arrive as Date or as the ISO string jsonb stores.
    value: value.type === "time" ? new Date(value.value).toISOString() : value.value,
  };
}

export function factResponse(fact: Fact): Record<string, unknown> {
  return {
    public_id: fact.publicId,
    subject: fact.subjectPublicId,
    predicate: fact.predicate,
    value: factValueResponse(fact.value),
    valid_from: fact.validFrom.toISOString(),
    valid_to: fact.validTo === null ? null : fact.validTo.toISOString(),
    recorded_at: fact.recordedAt.toISOString(),
    visibility: fact.visibility,
    status: fact.status,
    version: fact.version,
    confidence: fact.confidence,
  };
}

export function factConflictResponse(conflict: {
  existing: Fact;
  conflicting: Fact;
  overlapFrom: Date;
  overlapTo: Date | null;
}): Record<string, unknown> {
  return {
    subject: conflict.existing.subjectPublicId,
    predicate: conflict.existing.predicate,
    overlap_from: conflict.overlapFrom.toISOString(),
    overlap_to: conflict.overlapTo === null ? null : conflict.overlapTo.toISOString(),
    existing: factResponse(conflict.existing),
    conflicting: factResponse(conflict.conflicting),
  };
}

export function eventResponse(event: KnowledgeEvent): Record<string, unknown> {
  return {
    public_id: event.publicId,
    event_type: event.eventType,
    subject: event.subjectPublicId,
    occurred_at: event.occurredAt.toISOString(),
    recorded_at: event.recordedAt.toISOString(),
    properties: event.properties,
    confidence: event.confidence,
    visibility: event.visibility,
    status: event.status,
    version: event.version,
  };
}

// --- Fact/event revision history (read-only) ---

export function factRevisionResponse(view: FactRevisionView): Record<string, unknown> {
  return {
    public_id: view.factPublicId,
    subject: view.subjectPublicId,
    predicate: view.predicate,
    value: factValueResponse(view.value),
    valid_from: view.validFrom.toISOString(),
    valid_to: view.validTo === null ? null : view.validTo.toISOString(),
    visibility: view.visibility,
    status: view.status,
    confidence: view.confidence,
    version: view.version,
    change_kind: view.changeKind,
    changed_by: view.actorPublicId,
    reason: view.reason,
    recorded_at: view.recordedAt.toISOString(),
    superseded_at: view.supersededAt === null ? null : view.supersededAt.toISOString(),
  };
}

export function eventRevisionResponse(view: EventRevisionView): Record<string, unknown> {
  return {
    public_id: view.eventPublicId,
    event_type: view.eventType,
    subject: view.subjectPublicId,
    occurred_at: view.occurredAt.toISOString(),
    properties: view.properties,
    visibility: view.visibility,
    status: view.status,
    confidence: view.confidence,
    version: view.version,
    change_kind: view.changeKind,
    changed_by: view.actorPublicId,
    reason: view.reason,
    recorded_at: view.recordedAt.toISOString(),
    superseded_at: view.supersededAt === null ? null : view.supersededAt.toISOString(),
  };
}

export function publishRecordResponse(record: PublishRecordView): Record<string, unknown> {
  return {
    public_id: record.publicId,
    target_type: record.targetType,
    target_public_id: record.targetPublicId,
    version: record.version,
    action: record.action,
    changed_by: record.actorPublicId,
    reason: record.reason,
    created_at: record.createdAt.toISOString(),
    effective_ontology_version_id: record.effectiveOntologyPublicId,
    actor_type: record.actorType,
    auto: record.auto,
    policy_hash: record.policyHash,
    restored_from: record.restoredFromPublicId,
  };
}

export function relationConflictResponse(pair: RelationConflictPair): Record<string, unknown> {
  return { a: relationResponse(pair.a), b: relationResponse(pair.b) };
}

// --- Entity operation history (read-only) ---

export function operationResultResponse(result: EntityOperationResult): Record<string, unknown> {
  return {
    operation_public_id: result.operationPublicId,
    ...(result.canonicalPublicId === undefined
      ? {}
      : { canonical_public_id: result.canonicalPublicId }),
    affected: result.affected.map((change) => ({
      target_type: change.targetType,
      target_public_id: change.targetPublicId,
      action: change.action,
    })),
  };
}

/**
 * Internal bigint keys that can appear inside persisted operation snapshots
 * and conflict diffs. Stripping happens here at the API boundary only; the
 * persisted snapshots keep them for conditional restore.
 */
const INTERNAL_ID_KEYS = new Set(["relationTypeId"]);

export function stripInternalIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripInternalIds);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (!INTERNAL_ID_KEYS.has(key)) out[key] = stripInternalIds(item);
    }
    return out;
  }
  return value;
}

export function operationSummaryResponse(entry: OperationHistoryEntry): Record<string, unknown> {
  const operation = entry.operation;
  return {
    public_id: operation.publicId,
    operation_type: operation.operationType,
    status: operation.status,
    revert_status: operation.revertStatus,
    reason: operation.reason,
    actor_type: operation.actorType,
    actor_public_id: entry.actorPublicId,
    created_at: operation.createdAt.toISOString(),
    reverses_operation_public_id: entry.reversesOperationPublicId,
    reverted_by_operation_public_id: entry.revertedByOperationPublicId,
  };
}

export function operationChangeResponse(change: EntityOperationChange): Record<string, unknown> {
  return {
    target_type: change.targetType,
    target_public_id: change.targetPublicId,
    action: change.changeAction,
    before_version: change.beforeVersion,
    after_version: change.afterVersion,
    revert_status: change.revertStatus,
    revert_result: change.revertResult === null ? null : stripInternalIds(change.revertResult),
    diff: stripInternalIds(stateDiff(change.beforeState, change.afterState)),
  };
}

/**
 * The single snake_case wire shape for revert outcomes, shared by the live
 * revert response and persisted `revert_summary` projections. Stored snapshots
 * stay camelCase; normalization happens only here at the API boundary.
 */
export function revertResultResponse(result: RevertResult): Record<string, unknown> {
  return {
    operation_status: result.operationStatus,
    restored: result.restored.map((target) => ({
      target_type: target.targetType,
      target_public_id: target.targetPublicId,
    })),
    conflicts: result.conflicts.map((conflict) => ({
      target: {
        target_type: conflict.target.targetType,
        target_public_id: conflict.target.targetPublicId,
      },
      diff: stripInternalIds(conflict.diff),
    })),
  };
}

function revertSummaryResponse(summary: Record<string, unknown> | null): Record<string, unknown> | null {
  if (summary === null) return null;
  const parsed = parseRevertSummary(summary);
  if (parsed === undefined) {
    throw new AppError("internal_error", 500, "operation revert summary is malformed");
  }
  return revertResultResponse(parsed);
}

export function operationDetailResponse(
  entry: OperationHistoryEntry,
  changes: EntityOperationChange[],
): Record<string, unknown> {
  return {
    ...operationSummaryResponse(entry),
    changes: changes.map(operationChangeResponse),
    revert_summary: revertSummaryResponse(entry.operation.revertSummary),
  };
}

/** Public-safe entity snapshot for side-by-side candidate comparison. */
export function resolutionEntitySummaryResponse(summary: ResolutionEntitySummary): Record<string, unknown> {
  return {
    public_id: summary.publicId,
    name: summary.name,
    class_key: summary.classKey,
    class_name: summary.className,
    aliases: summary.aliases,
    properties: summary.properties,
    status: summary.status,
    merged_into: summary.mergedInto,
  };
}
