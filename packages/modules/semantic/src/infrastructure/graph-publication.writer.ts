import { sql, type Transaction } from "kysely";
import {
  AppError,
  createId,
  PostgresOutboxWriter,
  withTransaction,
  type Database,
  type Db,
  type IdempotentOutboxWriter,
} from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { GraphObjectSnapshot } from "../application/graph-object-snapshot.js";
import { normalizeEntityName } from "../domain/entity.js";
import { formatFactValue, type FactValue } from "../domain/fact.js";
import { OntologyService } from "../application/ontology-service.js";
import { OntologyResolver } from "../application/ontology-resolver.js";
import type { OntologyPort, ValidationError } from "../application/ports.js";
import {
  validationErrorToWire,
  type CandidateValidationError,
} from "../application/candidate-validation.js";
import {
  entityCreatedEvent,
  entityUpdatedEvent,
  eventDeprecatedEvent,
  eventPublishedEvent,
  factDeprecatedEvent,
  factPublishedEvent,
  relationCreatedEvent,
  relationUpdatedEvent,
} from "../application/knowledge-events.js";
import { PostgresEntityRevisionStore } from "./postgres-entity-revision.store.js";
import { PostgresGraphRepository } from "./postgres-graph.repository.js";
import { PostgresOntologyRepository } from "./postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "./postgres-ontology-resolver.js";
import { createGraphObjectSnapshotReader } from "./postgres-publish-record.js";

interface PublishCandidateBase {
  orgId: Id;
  createdBy: Id;
  targetType: string;
  payload: Record<string, unknown>;
  confidence: number | null;
  evidenceIds?: Id[];
}

export type PublishCandidateInput = PublishCandidateBase & { namespaceId: Id };

type NormalizedPublishInput = PublishCandidateBase & { namespaceId: Id };

type DeprecateInput = {
  orgId: Id;
  targetType: string;
  /** Exactly one of targetPublicId / legacy numeric targetId must be given. */
  targetPublicId?: string;
  targetId?: Id;
  namespaceId: Id;
  actorId: Id;
  reason: string;
};

/** Deprecation result with full before/after snapshots and the bound EOV. */
export interface DeprecateOutcome {
  targetId: Id;
  targetPublicId: string;
  version: number;
  snapshotBefore: GraphObjectSnapshot | null;
  snapshotAfter: GraphObjectSnapshot | null;
  effectiveOntologyVersionId: Id | null;
}

function requireNamespaceId(input: { namespaceId?: Id }): Id {
  const namespaceId = input.namespaceId;
  if (namespaceId === undefined) {
    throw new AppError("invalid_argument", 400, "namespace_id_required");
  }
  return namespaceId;
}

export type PublishTarget = "entity" | "relation" | "fact" | "event";

/** Auxiliary object created/promoted/resolved while publishing the primary. */
export interface PublishedObject {
  targetType: PublishTarget;
  targetId: Id;
  publicId: string;
  linkKind: "created" | "updated";
}

export type PublishOutcome =
  | {
      status: "published";
      targetType: PublishTarget;
      targetId: Id;
      publicId: string;
      version: number;
      linkKind: "created" | "updated";
      related: PublishedObject[];
      /** Pre-publish state for dedupe/promotion hits; null for fresh inserts. */
      snapshotBefore?: GraphObjectSnapshot | null;
      /** Captured centrally after the write commits inside the transaction. */
      snapshotAfter?: GraphObjectSnapshot | null;
      effectiveOntologyVersionId?: Id | null;
    }
  | { status: "conflict"; existingPublicId: string }
  | { status: "unsupported"; reason: string }
  | { status: "invalid"; errors: CandidateValidationError[] };

/**
 * Internal sentinel: a non-published outcome must roll back every write made
 * while attempting it (auxiliary endpoint inserts/promotions, outbox rows),
 * yet the outcome itself is a normal return value for the caller. Real
 * AppErrors are never wrapped and keep propagating.
 */
class PublishOutcomeRollback extends Error {
  constructor(readonly outcome: PublishOutcome) {
    super("publish_outcome_rollback");
  }
}

/**
 * Authoritative publish path for candidates: writes knowledge objects as
 * `published`, binds evidence links and detects conflicting live relations /
 * facts. Curation calls this through a port so it never touches semantic
 * tables itself. Fact/event publishes append the initial revision and emit
 * outbox events in the same transaction (Task 1.4 ruling 3).
 */
export function createGraphPublicationWriter(db: Db): {
  publish(input: PublishCandidateInput): Promise<PublishOutcome>;
  deprecate(input: DeprecateInput): Promise<DeprecateOutcome | undefined>;
} {
  const outbox = new PostgresOutboxWriter();
  return {
    async publish(input) {
      const normalized: NormalizedPublishInput = {
        ...input,
        namespaceId: requireNamespaceId(input),
      };
      // Validation, writes and evidence links share one transaction; the
      // ontology is rebuilt on trx so rule reads see the same snapshot.
      try {
        return await withTransaction(db, async (trx) => {
          const ontology: OntologyPort = new OntologyService(
            new PostgresOntologyRepository(trx),
            new OntologyResolver(new PostgresOntologyResolutionStore(trx)),
            new PostgresGraphRepository(trx),
          );
          const outcome = await publishByType(trx, ontology, outbox, normalized);
          if (outcome.status !== "published") {
            // Rejecting the primary must mutate nothing: auxiliary writes and
            // outbox rows made on the way to the outcome roll back with it.
            throw new PublishOutcomeRollback(outcome);
          }
          if ((input.evidenceIds ?? []).length > 0) {
            await bindEvidence(trx, normalized, outcome.targetType, outcome.targetId);
          }
          // Capture the committed after-snapshot + bound EOV for the record.
          const snapshots = createGraphObjectSnapshotReader(trx);
          const snapshotAfter = await snapshots[outcome.targetType](normalized.orgId, outcome.targetId);
          const eovRow = await sql<{ effective_ontology_version_id: string | null }>`
            select effective_ontology_version_id from ${sql.table(TARGET_TABLE[outcome.targetType])}
            where id = ${outcome.targetId}
          `.execute(trx);
          const eovRaw = eovRow.rows[0]?.effective_ontology_version_id ?? null;
          return {
            ...outcome,
            snapshotBefore: outcome.snapshotBefore ?? null,
            snapshotAfter,
            effectiveOntologyVersionId: eovRaw === null ? null : Number(eovRaw),
          };
        });
      } catch (error) {
        if (error instanceof PublishOutcomeRollback) return error.outcome;
        throw error;
      }
    },
    async deprecate(input) {
      const namespaceId = requireNamespaceId(input);
      const targetPublicId = await resolveDeprecateTarget(db, input, namespaceId);
      const resolved = { ...input, namespaceId, targetPublicId };
      if (input.targetType === "fact" || input.targetType === "event") {
        return deprecateKnowledge(db, outbox, resolved, input.targetType);
      }
      if (input.targetType !== "entity" && input.targetType !== "relation") return undefined;
      return deprecateGraphObject(db, outbox, resolved, input.targetType);
    },
  };
}

const TARGET_TABLE = {
  entity: "entities",
  relation: "relations",
  fact: "facts",
  event: "events",
} as const;

/**
 * Exactly one of targetPublicId / legacy numeric targetId. A numeric id is
 * resolved to its public id within the caller's org+namespace; a scoped miss
 * is a 404, while an unknown targetPublicId stays the legacy undefined result.
 */
async function resolveDeprecateTarget(
  db: Db,
  input: DeprecateInput,
  namespaceId: Id,
): Promise<string> {
  const hasPublic = input.targetPublicId !== undefined && input.targetPublicId !== "";
  const hasNumeric = input.targetId !== undefined;
  if (hasPublic === hasNumeric) {
    throw new AppError("invalid_argument", 400, "deprecate_target_required");
  }
  if (hasPublic) return input.targetPublicId!;
  const kind = input.targetType;
  if (kind !== "entity" && kind !== "relation" && kind !== "fact" && kind !== "event") {
    throw new AppError("not_found", 404, "deprecate_target_not_found");
  }
  const result = await sql<{ public_id: string }>`
    select public_id from ${sql.table(TARGET_TABLE[kind])}
    where id = ${input.targetId} and org_id = ${input.orgId} and namespace_id = ${namespaceId}
      ${kind === "entity" ? sql`and merged_into is null` : sql``}
  `.execute(db);
  const row = result.rows[0];
  if (row === undefined) {
    throw new AppError("not_found", 404, "deprecate_target_not_found");
  }
  return row.public_id;
}

/** Deprecate input after identifier resolution: public id is always present. */
type ResolvedDeprecateInput = Omit<DeprecateInput, "targetPublicId" | "targetId"> & {
  namespaceId: Id;
  targetPublicId: string;
};

/**
 * Entity/relation deprecation: lock, version bump and outbox event in one
 * transaction. Re-deprecating an already deprecated row is a no-op that
 * returns the current version. These tables carry no updated_by/recorded_at
 * columns (unlike facts/events), so only version/updated_at move.
 */
async function deprecateGraphObject(
  db: Db,
  outbox: IdempotentOutboxWriter,
  input: ResolvedDeprecateInput,
  kind: "entity" | "relation",
): Promise<DeprecateOutcome | undefined> {
  return withTransaction(db, async (trx) => {
    const snapshots = createGraphObjectSnapshotReader(trx);
    const table = kind === "entity" ? "entities" : "relations";
    const locked = await sql<{
      id: string;
      public_id: string;
      status: string;
      version: number;
      effective_ontology_version_id: string | null;
    }>`
      select id, public_id, status, version, effective_ontology_version_id from ${sql.table(table)}
      where public_id = ${input.targetPublicId}
        and org_id = ${input.orgId}
        and namespace_id = ${input.namespaceId}
        ${kind === "entity" ? sql`and merged_into is null` : sql``}
      for update
    `.execute(trx);
    const row = locked.rows[0];
    if (row === undefined) return undefined;
    const targetId = Number(row.id);
    const eovId =
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id);
    const before = await snapshots[kind](input.orgId, targetId);
    if (row.status === "deprecated") {
      return {
        targetId,
        targetPublicId: row.public_id,
        version: row.version,
        snapshotBefore: before,
        snapshotAfter: before,
        effectiveOntologyVersionId: eovId,
      };
    }
    const updated = await sql<{ version: number }>`
      update ${sql.table(table)} set
        status = 'deprecated', version = version + 1, updated_at = now()
      where id = ${targetId}
      returning version
    `.execute(trx);
    const version = updated.rows[0]!.version;
    const identity = { id: targetId, orgId: input.orgId, namespaceId: input.namespaceId, version };
    await outbox.appendIdempotent(
      trx,
      kind === "entity" ? entityUpdatedEvent(identity) : relationUpdatedEvent(identity),
    );
    const after = await snapshots[kind](input.orgId, targetId);
    return {
      targetId,
      targetPublicId: row.public_id,
      version,
      snapshotBefore: before,
      snapshotAfter: after,
      effectiveOntologyVersionId: eovId,
    };
  });
}

/**
 * Fact/event deprecation: lock, version bump, deprecate revision and outbox
 * event in one transaction. Re-deprecating an already deprecated row is a
 * no-op that returns the current version.
 */
async function deprecateKnowledge(
  db: Db,
  outbox: IdempotentOutboxWriter,
  input: ResolvedDeprecateInput,
  kind: "fact" | "event",
): Promise<DeprecateOutcome | undefined> {
  return withTransaction(db, async (trx) => {
    const snapshots = createGraphObjectSnapshotReader(trx);
    const table = kind === "fact" ? "facts" : "events";
    const locked = await sql<{
      id: string;
      public_id: string;
      org_id: string;
      namespace_id: string;
      status: string;
      version: number;
      effective_ontology_version_id: string | null;
      valid_from: Date | null;
      valid_to: Date | null;
      occurred_at: Date | null;
      properties: Record<string, unknown> | null;
      value_type: string | null;
      text_value: string | null;
      number_value: string | null;
      time_value: Date | null;
      bool_value: boolean | null;
    }>`
      select t.id, t.public_id, t.org_id, t.namespace_id, t.status, t.version,
             t.effective_ontology_version_id,
             ${kind === "fact" ? sql`t.valid_from, t.valid_to, null::timestamptz as occurred_at, null::jsonb as properties, v.value_type, v.text_value, v.number_value, v.time_value, v.bool_value` : sql`null::timestamptz as valid_from, null::timestamptz as valid_to, t.occurred_at, t.properties, null::varchar as value_type, null::text as text_value, null::numeric as number_value, null::timestamptz as time_value, null::boolean as bool_value`}
      from ${sql.table(table)} t
      ${kind === "fact" ? sql`left join fact_values v on v.fact_id = t.id` : sql``}
      where t.public_id = ${input.targetPublicId}
        and t.org_id = ${input.orgId}
        and t.namespace_id = ${input.namespaceId}
      for update of t
    `.execute(trx);
    const row = locked.rows[0];
    if (row === undefined) return undefined;
    const targetId = Number(row.id);
    const eovId =
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id);
    const before = await snapshots[kind](input.orgId, targetId);
    if (row.status === "deprecated") {
      return {
        targetId,
        targetPublicId: row.public_id,
        version: row.version,
        snapshotBefore: before,
        snapshotAfter: before,
        effectiveOntologyVersionId: eovId,
      };
    }
    // clock_timestamp, not now(): now() is transaction-start time and a wait
    // on the row lock above could otherwise backdate recorded_at before a
    // concurrent PATCH, inverting the recorded interval.
    const now = (await sql<{ now: Date }>`select clock_timestamp() as now`.execute(trx)).rows[0]!.now;
    const updated = await sql<{ version: number }>`
      update ${sql.table(table)} set
        status = 'deprecated', version = version + 1,
        updated_by = ${input.actorId}, recorded_at = ${now}, updated_at = now()
      where id = ${targetId}
      returning version
    `.execute(trx);
    const version = updated.rows[0]!.version;
    const store = new PostgresEntityRevisionStore(trx);
    if (kind === "fact") {
      await store.appendRevision(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "fact",
        targetId,
        effectiveFrom: row.valid_from!.toISOString(),
        effectiveTo: row.valid_to === null ? null : row.valid_to.toISOString(),
        value: factValueOf(row),
        changeKind: "deprecate",
        actorId: input.actorId,
        eovId,
        reason: input.reason,
        recordedAt: now.toISOString(),
      });
    } else {
      await store.appendRevision(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "event",
        targetId,
        effectiveFrom: row.occurred_at!.toISOString(),
        effectiveTo: null,
        value: row.properties ?? {},
        changeKind: "deprecate",
        actorId: input.actorId,
        eovId,
        reason: input.reason,
        recordedAt: now.toISOString(),
      });
    }
    const identity = { id: targetId, orgId: input.orgId, namespaceId: input.namespaceId, version };
    await outbox.appendIdempotent(
      trx,
      kind === "fact" ? factDeprecatedEvent(identity) : eventDeprecatedEvent(identity),
    );
    const after = await snapshots[kind](input.orgId, targetId);
    return {
      targetId,
      targetPublicId: row.public_id,
      version,
      snapshotBefore: before,
      snapshotAfter: after,
      effectiveOntologyVersionId: eovId,
    };
  });
}

function factValueOf(row: {
  value_type: string | null;
  text_value: string | null;
  number_value: string | null;
  time_value: Date | null;
  bool_value: boolean | null;
}): FactValue {
  switch (row.value_type) {
    case "number":
      return { type: "number", value: Number(row.number_value ?? 0) };
    case "time":
      return { type: "time", value: row.time_value ?? new Date(0) };
    case "bool":
      return { type: "bool", value: row.bool_value === true };
    default:
      return { type: "string", value: row.text_value ?? "" };
  }
}

function publishByType(
  trx: Transaction<Database>,
  ontology: OntologyPort,
  outbox: IdempotentOutboxWriter,
  input: NormalizedPublishInput,
): Promise<PublishOutcome> {
  if (input.targetType === "entity") return publishEntityIn(trx, ontology, outbox, input);
  if (input.targetType === "relation") return publishRelationIn(trx, ontology, outbox, input);
  if (input.targetType === "fact") return publishFactIn(trx, ontology, outbox, input);
  if (input.targetType === "event") return publishEventIn(trx, ontology, outbox, input);
  return Promise.resolve({ status: "unsupported", reason: "target_type_unsupported" });
}

/** Bound EOV id, or null for legacy unbound graphs (tolerated, backfill binds). */
export async function boundEovIdOrNull(ontology: OntologyPort, namespaceId: Id): Promise<Id | null> {
  try {
    return await ontology.boundEovId(namespaceId);
  } catch (error) {
    if (error instanceof AppError && error.code === "not_found") return null;
    throw error;
  }
}

function invalid(errors: ValidationError[]): PublishOutcome {
  return { status: "invalid", errors: errors.map(validationErrorToWire) };
}

async function bindEvidence(
  db: Db,
  input: NormalizedPublishInput,
  targetType: PublishTarget,
  targetId: Id,
): Promise<void> {
  await sql`
    insert into evidence_links (evidence_id, target_type, target_id, relation)
    select e.id, ${targetType}, ${targetId}, 'supports'
    from evidences e
    where e.org_id = ${input.orgId}
      and e.namespace_id = ${input.namespaceId}
      and e.id = any(${input.evidenceIds ?? []}::bigint[])
    on conflict (evidence_id, target_type, target_id, relation) do nothing
  `.execute(db);
}

/**
 * Also called by resolveEntity inside the caller's transaction (no nesting).
 * With `related`, the published entity is appended as an auxiliary object.
 */
async function publishEntityIn(
  trx: Transaction<Database>,
  ontology: OntologyPort,
  outbox: IdempotentOutboxWriter,
  input: NormalizedPublishInput,
  related?: PublishedObject[],
): Promise<PublishOutcome> {
  const classId = toIdOrNull(input.payload.class_id);
  const name = String(input.payload.name ?? "").trim();
  if (name === "") {
    return invalid([{ code: "missing_required", field: "name", objectType: "entity" }]);
  }
  if (classId === null) {
    return invalid([{ code: "unknown_class", field: "class", objectType: "entity" }]);
  }
  const properties = (input.payload.properties as Record<string, unknown> | undefined) ?? {};
  const normalized = normalizeEntityName(name);
  const eovId = await boundEovIdOrNull(ontology, input.namespaceId);
  const identity = (id: Id, version: number) => ({
    id,
    orgId: input.orgId,
    namespaceId: input.namespaceId,
    version,
  });
  let snapshotBefore: GraphObjectSnapshot | null = null;
  const published = (
    targetId: Id,
    publicId: string,
    version: number,
    linkKind: "created" | "updated",
  ): PublishOutcome => {
    related?.push({ targetType: "entity", targetId, publicId, linkKind });
    return {
      status: "published",
      targetType: "entity",
      targetId,
      publicId,
      version,
      linkKind,
      related: [],
      snapshotBefore,
    };
  };

  const existing = await findEntity(trx, input.namespaceId, classId, normalized);
  if (existing !== undefined) {
    snapshotBefore = await createGraphObjectSnapshotReader(trx).entity(input.orgId, existing.id);
    if (existing.status !== "published" && existing.status !== "active") {
      const promoted = await sql<{ version: number }>`
        update entities set
          status = 'published', version = version + 1,
          effective_ontology_version_id = coalesce(${eovId}, effective_ontology_version_id),
          updated_at = now()
        where id = ${existing.id}
        returning version
      `.execute(trx);
      const version = promoted.rows[0]!.version;
      await outbox.appendIdempotent(trx, entityUpdatedEvent(identity(existing.id, version)));
      return published(existing.id, existing.publicId, version, "updated");
    }
    return published(existing.id, existing.publicId, existing.version, "updated");
  }

  // Shared write gate on the insert path only; existing-entity no-op/promotion
  // keep legacy behavior. Unbound graphs skip (legacy tolerance).
  if ((await ontology.effectiveView(input.namespaceId)) !== undefined) {
    const cls = await ontology.resolveClass(input.namespaceId, { classId });
    if (cls === undefined) {
      return invalid([{ code: "unknown_class", field: "class", objectType: "entity" }]);
    }
    const validation = await ontology.validateEntity({
      namespaceId: input.namespaceId,
      classKey: cls.classKey,
      properties,
    });
    // Primary candidates enforce the full structural+rule error set. Auxiliary
    // endpoints are auto-created with properties:{} and stay rule-gated only,
    // so a relation can still materialize its endpoints (Task 2.4 review I1).
    const errors = related === undefined
      ? validation.errors
      : validation.errors.filter((e) => e.code === "ontology_rule_violation");
    if (errors.length > 0) return invalid(errors);
  }

  const inserted = await sql<{ id: string; public_id: string; version: number }>`
    insert into entities (
      public_id, org_id, namespace_id, class_id, canonical_name, normalized_name,
      properties, visibility, confidence, created_by, status, effective_ontology_version_id
    ) values (
      ${createId()}, ${input.orgId}, ${input.namespaceId}, ${classId},
      ${name}, ${normalized}, ${JSON.stringify(properties)}::jsonb, 'space',
      ${input.confidence}, ${input.createdBy}, 'published', ${eovId}
    )
    on conflict (namespace_id, class_id, normalized_name) where merged_into is null do nothing
    returning id, public_id, version
  `.execute(trx);
  const insertedRow = inserted.rows[0];
  if (insertedRow !== undefined) {
    const targetId = Number(insertedRow.id);
    await outbox.appendIdempotent(
      trx,
      entityCreatedEvent(identity(targetId, insertedRow.version)),
    );
    return published(targetId, insertedRow.public_id, insertedRow.version, "created");
  }
  // Raced insert: the winner's transaction emits its own created event.
  const raced = await findEntity(trx, input.namespaceId, classId, normalized);
  if (raced === undefined) {
    return { status: "unsupported", reason: "entity_insert_conflict" };
  }
  return published(raced.id, raced.publicId, raced.version, "updated");
}

async function publishRelationIn(
  trx: Transaction<Database>,
  ontology: OntologyPort,
  outbox: IdempotentOutboxWriter,
  input: NormalizedPublishInput,
): Promise<PublishOutcome> {
  const typeId = toIdOrNull(input.payload.type_id);
  const subjectName = String(input.payload.subject_name ?? "").trim();
  const objectName = String(input.payload.object_name ?? "").trim();
  const shapeErrors: ValidationError[] = [];
  if (subjectName === "") {
    shapeErrors.push({ code: "missing_required", field: "subject_name", objectType: "relation" });
  }
  if (objectName === "") {
    shapeErrors.push({ code: "missing_required", field: "object_name", objectType: "relation" });
  }
  if (typeId === null) {
    shapeErrors.push({ code: "unknown_relation_type", field: "type", objectType: "relation" });
  }
  if (shapeErrors.length > 0 || typeId === null) return invalid(shapeErrors);
  const subjectTag = toIdOrNull(input.payload.subject_tag_id);
  const objectTag = toIdOrNull(input.payload.object_tag_id);
  const related: PublishedObject[] = [];
  const eovId = await boundEovIdOrNull(ontology, input.namespaceId);

  const subject = await resolveEntity(trx, ontology, outbox, input, subjectName, subjectTag, related);
  const object = await resolveEntity(trx, ontology, outbox, input, objectName, objectTag, related);
  if (subject === undefined || object === undefined) {
    return invalid([
      {
        code: "missing_required",
        field: subject === undefined ? "subject_name" : "object_name",
        objectType: "relation",
      },
    ]);
  }
  if (subject.id === object.id) {
    return { status: "unsupported", reason: "relation_self_loop" };
  }

  // Shared endpoint-class + cardinality write gate; unbound legacy graphs keep
  // pre-rule behavior. Relations are always primary: full error set enforced.
  if ((await ontology.effectiveView(input.namespaceId)) !== undefined) {
    const ref = await ontology.resolveRelationType(input.namespaceId, { relationTypeId: typeId });
    if (ref === undefined) {
      return invalid([{ code: "unknown_relation_type", field: "type", objectType: "relation" }]);
    }
    const validation = await ontology.validateRelation({
      namespaceId: input.namespaceId,
      relationKey: ref.relationKey,
      subjectClassKey: subject.classKey,
      objectClassKey: object.classKey,
      subjectId: subject.id,
      objectId: object.id,
    });
    if (validation.errors.length > 0) return invalid(validation.errors);
  }

  const conflicting = await sql<{ public_id: string }>`
    select public_id from relations
    where namespace_id = ${input.namespaceId}
      and subject_id = ${subject.id}
      and object_id = ${object.id}
      and relation_type_id = ${typeId}
      and status = 'published'
      and (valid_to is null or valid_to > now())
    limit 1
  `.execute(trx);
  const conflictRow = conflicting.rows[0];
  if (conflictRow !== undefined) {
    return { status: "conflict", existingPublicId: conflictRow.public_id };
  }

  const inserted = await sql<{ id: string; public_id: string; version: number }>`
    insert into relations (
      public_id, org_id, namespace_id, subject_id, relation_type_id, object_id,
      properties, valid_from, valid_to, visibility, confidence, created_by, status,
      effective_ontology_version_id
    ) values (
      ${createId()}, ${input.orgId}, ${input.namespaceId},
      ${subject.id}, ${typeId},
      ${object.id}, ${JSON.stringify(input.payload.properties ?? {})}::jsonb,
      now(), null, 'space', ${input.confidence}, ${input.createdBy}, 'published',
      ${eovId}
    )
    returning id, public_id, version
  `.execute(trx);
  const row = inserted.rows[0];
  if (row === undefined) {
    return { status: "unsupported", reason: "relation_insert_failed" };
  }
  const targetId = Number(row.id);
  await outbox.appendIdempotent(
    trx,
    relationCreatedEvent({
      id: targetId,
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      version: row.version,
    }),
  );
  return {
    status: "published",
    targetType: "relation",
    targetId,
    publicId: row.public_id,
    version: row.version,
    linkKind: "created",
    related,
  };
}

async function publishFactIn(
  trx: Transaction<Database>,
  ontology: OntologyPort,
  outbox: IdempotentOutboxWriter,
  input: NormalizedPublishInput,
): Promise<PublishOutcome> {
  const predicate = typeof input.payload.predicate === "string" ? input.payload.predicate.trim() : "";
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(predicate)) {
    return invalid([{ code: "invalid_predicate", field: "predicate", objectType: "fact" }]);
  }
  const value = parseFactValue(input.payload.value);
  if (value === undefined) {
    return invalid([{ code: "type_mismatch", field: "value", objectType: "fact" }]);
  }
  const validFrom =
    input.payload.valid_from === undefined ? new Date() : parseDate(input.payload.valid_from);
  const validTo =
    input.payload.valid_to === undefined || input.payload.valid_to === null
      ? null
      : parseDate(input.payload.valid_to);
  if (validFrom === undefined) {
    return invalid([{ code: "type_mismatch", field: "valid_from", objectType: "fact" }]);
  }
  if (validTo === undefined) {
    return invalid([{ code: "type_mismatch", field: "valid_to", objectType: "fact" }]);
  }
  if (validTo !== null && validTo.getTime() <= validFrom.getTime()) {
    return invalid([{ code: "type_mismatch", field: "valid_to", objectType: "fact" }]);
  }
  const visibility = parseVisibility(input.payload.visibility);
  if (visibility === undefined) {
    return invalid([{ code: "type_mismatch", field: "visibility", objectType: "fact" }]);
  }
  const typed = factColumns(value);
  const related: PublishedObject[] = [];
  const subject = await resolvePayloadSubject(trx, ontology, outbox, input, input.payload, related);
  if (subject === undefined) {
    return invalid([{ code: "missing_required", field: "subject", objectType: "fact" }]);
  }
  const stamped = await stampFactOntology(ontology, input.namespaceId, subject.classKey, predicate);
  if ("error" in stamped) {
    return invalid([stamped.error]);
  }
  // Reuse the shared write gate; unbound legacy graphs keep the pre-rule
  // behavior, mirroring stampFactOntology's not_found tolerance.
  if ((await ontology.effectiveView(input.namespaceId)) !== undefined) {
    const validation = await ontology.validateFact({
      namespaceId: input.namespaceId,
      subjectClassKey: subject.classKey ?? "",
      predicate,
      value,
      subjectId: subject.id,
      validFrom,
      validTo,
    });
    // Facts are always primary: full structural+rule error set enforced.
    if (validation.errors.length > 0) return invalid(validation.errors);
  }

  const overlaps = await sql<{
    id: string;
    public_id: string;
    object_type: string;
    object_value: string;
    version: number;
  }>`
    select id, public_id, object_type, object_value, version
    from facts
    where org_id = ${input.orgId}
      and namespace_id = ${input.namespaceId}
      and subject_id = ${subject.id}
      and predicate = ${predicate}
      and status = 'published'
      ${validTo === null ? sql`` : sql`and valid_from < ${validTo}`}
      and (valid_to is null or valid_to > ${validFrom})
    order by id
  `.execute(trx);
  if (overlaps.rows.length > 0) {
    const objectValue = formatFactValue(value);
    const conflict = overlaps.rows.find(
      (row) => row.object_type !== value.type || row.object_value !== objectValue,
    );
    if (conflict !== undefined) {
      return { status: "conflict", existingPublicId: conflict.public_id };
    }
    const same = overlaps.rows[0]!;
    return {
      status: "published",
      targetType: "fact",
      targetId: Number(same.id),
      publicId: same.public_id,
      version: same.version,
      linkKind: "updated",
      related,
      snapshotBefore: await createGraphObjectSnapshotReader(trx).fact(input.orgId, Number(same.id)),
    };
  }

  const now = (await sql<{ now: Date }>`select now() as now`.execute(trx)).rows[0]!.now;
  const inserted = await sql<{ id: string; public_id: string; version: number }>`
    with inserted as (
      insert into facts (
        public_id, org_id, namespace_id, subject_id, predicate,
        effective_ontology_version_id, property_key, property_id, object_type,
        object_value, valid_from, valid_to, recorded_at, visibility, confidence,
        created_by, status
      ) values (
        ${createId()}, ${input.orgId}, ${input.namespaceId},
        ${subject.id}, ${predicate},
        ${stamped.eovId}, ${stamped.propertyKey}, ${stamped.propertyId},
        ${value.type}::varchar, ${formatFactValue(value)}::text,
        ${validFrom}, ${validTo}, ${now}, ${visibility}, ${input.confidence},
        ${input.createdBy}, 'published'
      )
      returning id, public_id, version
    ), stored_value as (
      insert into fact_values (fact_id, value_type, text_value, number_value, time_value, bool_value)
      select inserted.id, ${value.type}::varchar, ${typed.text}::text,
             ${typed.number}::numeric, ${typed.time}::timestamptz, ${typed.bool}::boolean
      from inserted
      returning fact_id
    )
    select id, public_id, version from inserted
  `.execute(trx);
  const row = inserted.rows[0];
  if (row === undefined) {
    return { status: "unsupported", reason: "fact_insert_failed" };
  }
  const targetId = Number(row.id);
  await new PostgresEntityRevisionStore(trx).appendRevision(trx, {
    orgId: input.orgId,
    namespaceId: input.namespaceId,
    targetType: "fact",
    targetId,
    effectiveFrom: validFrom.toISOString(),
    effectiveTo: validTo === null ? null : validTo.toISOString(),
    value,
    changeKind: "publish",
    actorId: input.createdBy,
    eovId: stamped.eovId,
    reason: "",
    recordedAt: now.toISOString(),
  });
  await outbox.appendIdempotent(
    trx,
    factPublishedEvent({ id: targetId, orgId: input.orgId, namespaceId: input.namespaceId, version: row.version }),
  );
  return {
    status: "published",
    targetType: "fact",
    targetId,
    publicId: row.public_id,
    version: row.version,
    linkKind: "created",
    related,
  };
}

/**
 * Bound-EOV stamp for candidate facts. Legacy unbound graphs publish without
 * a stamp (the startup backfill binds them); a bound graph must resolve the
 * predicate or the candidate is invalid.
 */
async function stampFactOntology(
  ontology: OntologyPort,
  namespaceId: Id,
  classKey: string | null,
  predicate: string,
): Promise<
  | { eovId: Id | null; propertyKey: string | null; propertyId: Id | null }
  | { error: ValidationError }
> {
  let eovId: Id;
  try {
    eovId = await ontology.boundEovId(namespaceId);
  } catch (error) {
    if (error instanceof AppError && error.code === "not_found") {
      return { eovId: null, propertyKey: null, propertyId: null };
    }
    throw error;
  }
  if (classKey === null) {
    return { error: { code: "class_mismatch", field: "subject", objectType: "fact" } };
  }
  const property = await ontology.resolveFactProperty(namespaceId, classKey, predicate);
  if (property === undefined) {
    return { error: { code: "unknown_property", field: "predicate", objectType: "fact" } };
  }
  return { eovId, propertyKey: property.propertyKey, propertyId: property.propertyId };
}

async function publishEventIn(
  trx: Transaction<Database>,
  ontology: OntologyPort,
  outbox: IdempotentOutboxWriter,
  input: NormalizedPublishInput,
): Promise<PublishOutcome> {
  const eventType =
    typeof input.payload.event_type === "string" ? input.payload.event_type.trim() : "";
  if (eventType === "" || eventType.length > 64) {
    return invalid([{ code: "missing_required", field: "event_type", objectType: "event" }]);
  }
  const occurredAt = parseDate(input.payload.occurred_at);
  if (occurredAt === undefined) {
    return invalid([{ code: "type_mismatch", field: "occurred_at", objectType: "event" }]);
  }
  const properties = input.payload.properties;
  if (
    properties !== undefined &&
    (properties === null || typeof properties !== "object" || Array.isArray(properties))
  ) {
    return invalid([{ code: "type_mismatch", field: "properties", objectType: "event" }]);
  }
  const visibility = parseVisibility(input.payload.visibility);
  if (visibility === undefined) {
    return invalid([{ code: "type_mismatch", field: "visibility", objectType: "event" }]);
  }
  const related: PublishedObject[] = [];
  const subject = await resolvePayloadSubject(trx, ontology, outbox, input, input.payload, related);
  if (subject === undefined) {
    return invalid([{ code: "missing_required", field: "subject", objectType: "event" }]);
  }
  const eovId = await boundEovIdOrNull(ontology, input.namespaceId);
  const now = (await sql<{ now: Date }>`select now() as now`.execute(trx)).rows[0]!.now;
  const inserted = await sql<{ id: string; public_id: string; version: number }>`
    insert into events (
      public_id, org_id, namespace_id, event_type, subject_id, occurred_at,
      effective_ontology_version_id, properties, recorded_at, confidence,
      visibility, created_by, status
    ) values (
      ${createId()}, ${input.orgId}, ${input.namespaceId}, ${eventType},
      ${subject.id}, ${occurredAt}, ${eovId},
      ${JSON.stringify(properties ?? {})}::jsonb, ${now}, ${input.confidence},
      ${visibility}, ${input.createdBy}, 'published'
    )
    returning id, public_id, version
  `.execute(trx);
  const row = inserted.rows[0];
  if (row === undefined) {
    return { status: "unsupported", reason: "event_insert_failed" };
  }
  const targetId = Number(row.id);
  await new PostgresEntityRevisionStore(trx).appendRevision(trx, {
    orgId: input.orgId,
    namespaceId: input.namespaceId,
    targetType: "event",
    targetId,
    effectiveFrom: occurredAt.toISOString(),
    effectiveTo: null,
    value: properties ?? {},
    changeKind: "publish",
    actorId: input.createdBy,
    eovId,
    reason: "",
    recordedAt: now.toISOString(),
  });
  await outbox.appendIdempotent(
    trx,
    eventPublishedEvent({ id: targetId, orgId: input.orgId, namespaceId: input.namespaceId, version: row.version }),
  );
  return {
    status: "published",
    targetType: "event",
    targetId,
    publicId: row.public_id,
    version: row.version,
    linkKind: "created",
    related,
  };
}

async function resolvePayloadSubject(
  trx: Transaction<Database>,
  ontology: OntologyPort,
  outbox: IdempotentOutboxWriter,
  input: NormalizedPublishInput,
  payload: Record<string, unknown>,
  related?: PublishedObject[],
): Promise<EntityRef | undefined> {
  const subjectId = toIdOrNull(payload.subject_id);
  if (subjectId !== null) {
    const result = await sql<{
      id: string;
      public_id: string;
      status: string;
      version: number;
      class_key: string | null;
    }>`
      select e.id, e.public_id, e.status, e.version, c.class_key
      from entities e
      left join ontology_classes c on c.id = e.class_id
      where e.id = ${subjectId}
        and e.org_id = ${input.orgId}
        and e.namespace_id = ${input.namespaceId}
        and e.merged_into is null
    `.execute(trx);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    let version = row.version;
    if (row.status !== "published" && row.status !== "active") {
      const promoted = await sql<{ version: number }>`
        update entities set status = 'published', version = version + 1, updated_at = now()
        where id = ${row.id}
        returning version
      `.execute(trx);
      version = promoted.rows[0]!.version;
      await outbox.appendIdempotent(
        trx,
        entityUpdatedEvent({ id: Number(row.id), orgId: input.orgId, namespaceId: input.namespaceId, version }),
      );
    }
    related?.push({
      targetType: "entity",
      targetId: Number(row.id),
      publicId: row.public_id,
      linkKind: "updated",
    });
    return {
      id: Number(row.id),
      publicId: row.public_id,
      status: "published",
      version,
      classKey: row.class_key,
    };
  }
  const subjectName =
    typeof payload.subject_name === "string" ? payload.subject_name.trim() : "";
  if (subjectName === "") return undefined;
  return resolveEntity(
    trx, ontology, outbox, input, subjectName, toIdOrNull(payload.subject_tag_id), related,
  );
}

export function parseFactValue(raw: unknown): FactValue | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  if (record.type === "string") {
    return typeof record.value === "string"
      ? { type: "string", value: record.value }
      : undefined;
  }
  if (record.type === "number") {
    return typeof record.value === "number" && Number.isFinite(record.value)
      ? { type: "number", value: record.value }
      : undefined;
  }
  if (record.type === "time") {
    const value = parseDate(record.value);
    return value === undefined ? undefined : { type: "time", value };
  }
  if (record.type === "bool") {
    return typeof record.value === "boolean"
      ? { type: "bool", value: record.value }
      : undefined;
  }
  return undefined;
}

export function factColumns(value: FactValue): {
  text: string | null;
  number: number | null;
  time: Date | null;
  bool: boolean | null;
} {
  return {
    text: value.type === "string" ? value.value : null,
    number: value.type === "number" ? value.value : null,
    time: value.type === "time" ? value.value : null,
    bool: value.type === "bool" ? value.value : null,
  };
}

function parseDate(value: unknown): Date | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value;
  }
  if (typeof value !== "string" || value.trim() === "") {
    return undefined;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function parseVisibility(value: unknown): "space" | "restricted" | undefined {
  if (value === undefined || value === null) return "space";
  if (value === "space" || value === "restricted") return value;
  return undefined;
}

interface EntityRef {
  id: Id;
  publicId: string;
  status: string;
  version: number;
  classKey: string | null;
}

async function findEntity(
  db: Db,
  namespaceId: Id,
  classId: Id,
  normalized: string,
): Promise<EntityRef | undefined> {
  const result = await sql<{
    id: string;
    public_id: string;
    status: string;
    version: number;
    class_key: string | null;
  }>`
    select e.id, e.public_id, e.status, e.version, c.class_key
    from entities e
    left join ontology_classes c on c.id = e.class_id
    where e.namespace_id = ${namespaceId} and e.class_id = ${classId}
      and e.normalized_name = ${normalized} and e.merged_into is null
  `.execute(db);
  const row = result.rows[0];
  return row === undefined
    ? undefined
    : {
        id: Number(row.id),
        publicId: row.public_id,
        status: row.status,
        version: row.version,
        classKey: row.class_key,
      };
}

async function resolveEntity(
  trx: Transaction<Database>,
  ontology: OntologyPort,
  outbox: IdempotentOutboxWriter,
  input: NormalizedPublishInput,
  name: string,
  classId: Id | null,
  related?: PublishedObject[],
): Promise<EntityRef | undefined> {
  const normalized = normalizeEntityName(name);
  const result = await sql<{
    id: string;
    public_id: string;
    status: string;
    version: number;
    class_key: string | null;
  }>`
    select e.id, e.public_id, e.status, e.version, c.class_key
    from entities e
    left join ontology_classes c on c.id = e.class_id
    where e.namespace_id = ${input.namespaceId} and e.normalized_name = ${normalized}
      and e.merged_into is null
      ${classId === null ? sql`` : sql`and e.class_id = ${classId}`}
    order by (e.status in ('active', 'published')) desc, e.id
    limit 1
  `.execute(trx);
  const row = result.rows[0];
  if (row !== undefined) {
    let version = row.version;
    if (row.status !== "published" && row.status !== "active") {
      const promoted = await sql<{ version: number }>`
        update entities set status = 'published', version = version + 1, updated_at = now()
        where id = ${row.id}
        returning version
      `.execute(trx);
      version = promoted.rows[0]!.version;
      await outbox.appendIdempotent(
        trx,
        entityUpdatedEvent({ id: Number(row.id), orgId: input.orgId, namespaceId: input.namespaceId, version }),
      );
    }
    related?.push({
      targetType: "entity",
      targetId: Number(row.id),
      publicId: row.public_id,
      linkKind: "updated",
    });
    return {
      id: Number(row.id),
      publicId: row.public_id,
      status: "published",
      version,
      classKey: row.class_key,
    };
  }
  if (classId === null) {
    return undefined;
  }
  // Relation arrived before its endpoint candidate was approved; publish the
  // endpoint so a usable edge exists. publishEntityIn records the auxiliary.
  const outcome = await publishEntityIn(
    trx,
    ontology,
    outbox,
    {
      ...input,
      targetType: "entity",
      payload: { class_id: classId, name, properties: {} },
    },
    related,
  );
  if (outcome.status !== "published") {
    return undefined;
  }
  const classKey = await sql<{ class_key: string }>`
    select class_key from ontology_classes where id = ${classId}
  `.execute(trx);
  return {
    id: outcome.targetId,
    publicId: outcome.publicId,
    status: "published",
    version: outcome.version,
    classKey: classKey.rows[0]?.class_key ?? null,
  };
}

function toIdOrNull(value: unknown): Id | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}
