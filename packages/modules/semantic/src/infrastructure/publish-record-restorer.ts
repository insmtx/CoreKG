import { sql, type Transaction } from "kysely";
import {
  createId,
  PostgresOutboxWriter,
  withTransaction,
  type Database,
  type Db,
  type IdempotentOutboxWriter,
} from "@corekg/framework";
import type { Id } from "@corekg/shared";
import {
  graphObjectSnapshotSchema,
  type GraphObjectSnapshot,
} from "../application/graph-object-snapshot.js";
import { normalizeEntityName } from "../domain/entity.js";
import { formatFactValue } from "../domain/fact.js";
import { OntologyService } from "../application/ontology-service.js";
import { OntologyResolver } from "../application/ontology-resolver.js";
import type { OntologyPort, ValidationError } from "../application/ports.js";
import {
  validationErrorToWire,
  type CandidateValidationError,
} from "../application/candidate-validation.js";
import type { PublishRecordActorType } from "../application/knowledge-transactions.js";
import {
  entityCreatedEvent,
  entityUpdatedEvent,
  eventPublishedEvent,
  eventUpdatedEvent,
  factPublishedEvent,
  factUpdatedEvent,
  relationCreatedEvent,
  relationUpdatedEvent,
} from "../application/knowledge-events.js";
import { PostgresEntityRevisionStore } from "./postgres-entity-revision.store.js";
import { PostgresGraphRepository } from "./postgres-graph.repository.js";
import { PostgresOntologyRepository } from "./postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "./postgres-ontology-resolver.js";
import {
  appendPublishRecord,
  createGraphObjectSnapshotReader,
} from "./postgres-publish-record.js";
import {
  boundEovIdOrNull,
  factColumns,
  parseFactValue,
} from "./graph-publication.writer.js";

type TargetType = "entity" | "relation" | "fact" | "event";

/**
 * Restore result record; structurally matches curation's PublishRecord domain
 * object so the curation port stays decoupled from semantic internals.
 */
export interface RestoredRecord {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  targetType: TargetType;
  targetId: Id;
  targetPublicId: string;
  version: number;
  action: "publish" | "update" | "deprecate" | "delete" | "restore";
  publishedBy: Id | null;
  changedByPublicId: string | null;
  evidenceIds: Id[];
  reason: string;
  createdAt: Date;
  snapshotBefore: GraphObjectSnapshot | null;
  snapshotAfter: GraphObjectSnapshot | null;
  effectiveOntologyVersionId: Id | null;
  effectiveOntologyPublicId: string | null;
  actorType: PublishRecordActorType;
  auto: boolean;
  policyHash: string | null;
  restoredFrom: Id | null;
  restoredFromPublicId: string | null;
}

export type RestoreOutcome =
  | { status: "not_found" }
  | { status: "snapshot_unavailable" }
  | { status: "invalid"; errors: CandidateValidationError[] }
  | { status: "conflict"; reason: string }
  | {
      status: "restored";
      record: RestoredRecord;
      targetType: TargetType;
      targetPublicId: string;
      version: number;
    };

export interface RestoreInput {
  orgId: Id;
  recordPublicId: string;
  actorId: Id;
  actorType: PublishRecordActorType;
  reason: string;
}

/**
 * Internal sentinel: invalid/conflict outcomes must roll back every write made
 * while attempting the restore, yet return as normal values. Real AppErrors
 * keep propagating (mirrors the publication writer).
 */
class RestoreRollback extends Error {
  constructor(readonly outcome: RestoreOutcome) {
    super("restore_outcome_rollback");
  }
}

interface SourceRecord {
  id: Id;
  namespaceId: Id;
  targetType: TargetType;
  targetPublicId: string;
  evidenceIds: Id[];
  /** Raw jsonb; only trusted after graphObjectSnapshotSchema validation. */
  snapshotBefore: unknown;
  snapshotAfter: unknown;
}

/**
 * Re-applies a publish record's snapshot onto its target (design §6.6, Task
 * 2.5). The chosen snapshot is schema-validated and must match the record's
 * target_type/public_id; missing/malformed/future-version snapshots return
 * `snapshot_unavailable` before any write. Existing rows advance to current
 * version + 1; deleted rows are recreated under the same public id at snapshot
 * version + 1 with evidence copied from the source record. The whole attempt
 * shares one transaction and revalidates against the namespace's current bound
 * EOV; invalid/conflict outcomes roll back completely. Restore carries no
 * reviewer-role or self-review check (ruling 8): namespace write + plugin gate
 * only.
 *
 * Merge boundary (M2): restore never clears `merged_into` — a still-merged row
 * keeps its redirect — and endpoint resolution does not follow merge chains,
 * so a merged endpoint fails closed as a conflict instead of redirecting.
 */
export function createPublishRecordRestorer(db: Db): {
  restore(input: RestoreInput): Promise<RestoreOutcome>;
} {
  const outbox = new PostgresOutboxWriter();
  return {
    async restore(input) {
      const source = await findSourceRecord(db, input.orgId, input.recordPublicId);
      if (source === undefined) return { status: "not_found" };
      const raw = source.snapshotBefore ?? source.snapshotAfter;
      if (raw === null || raw === undefined) return { status: "snapshot_unavailable" };
      const parsed = graphObjectSnapshotSchema.safeParse(raw);
      if (!parsed.success) return { status: "snapshot_unavailable" };
      const snapshot = parsed.data;
      if (snapshot.target_type !== source.targetType || snapshot.public_id !== source.targetPublicId) {
        return { status: "snapshot_unavailable" };
      }
      try {
        return await withTransaction(db, async (trx) => {
          const ontology: OntologyPort = new OntologyService(
            new PostgresOntologyRepository(trx),
            new OntologyResolver(new PostgresOntologyResolutionStore(trx)),
            new PostgresGraphRepository(trx),
          );
          const snapshots = createGraphObjectSnapshotReader(trx);
          const applied = await applySnapshot(trx, ontology, outbox, snapshots, source, snapshot, input);
          const record = await appendPublishRecord(trx, {
            orgId: input.orgId,
            namespaceId: source.namespaceId,
            targetType: source.targetType,
            targetId: applied.targetId,
            targetPublicId: source.targetPublicId,
            version: applied.version,
            action: "restore",
            publishedBy: input.actorId,
            reason: input.reason,
            snapshotBefore: applied.before,
            snapshotAfter: applied.after,
            actorType: input.actorType,
            auto: false,
            policyHash: null,
            restoredFrom: source.id,
          });
          const full = await readRecord(trx, record.id);
          return {
            status: "restored",
            record: full,
            targetType: source.targetType,
            targetPublicId: source.targetPublicId,
            version: applied.version,
          };
        });
      } catch (error) {
        if (error instanceof RestoreRollback) return error.outcome;
        throw error;
      }
    },
  };
}

async function findSourceRecord(
  db: Db,
  orgId: Id,
  publicId: string,
): Promise<SourceRecord | undefined> {
  const result = await sql<{
    id: string;
    namespace_id: string;
    target_type: string;
    target_public_id: string;
    evidence_ids: string[];
    snapshot_before: unknown;
    snapshot_after: unknown;
  }>`
    select id, namespace_id, target_type, target_public_id, evidence_ids,
           snapshot_before, snapshot_after
    from publish_records
    where org_id = ${orgId} and public_id = ${publicId}
  `.execute(db);
  const row = result.rows[0];
  if (row === undefined) return undefined;
  return {
    id: Number(row.id),
    namespaceId: Number(row.namespace_id),
    targetType: row.target_type as TargetType,
    targetPublicId: row.target_public_id,
    evidenceIds: row.evidence_ids.map(Number),
    snapshotBefore: row.snapshot_before,
    snapshotAfter: row.snapshot_after,
  };
}

interface Applied {
  targetId: Id;
  version: number;
  before: GraphObjectSnapshot | null;
  after: GraphObjectSnapshot | null;
}

async function applySnapshot(
  trx: Transaction<Database>,
  ontology: OntologyPort,
  outbox: IdempotentOutboxWriter,
  snapshots: ReturnType<typeof createGraphObjectSnapshotReader>,
  source: SourceRecord,
  snapshot: GraphObjectSnapshot,
  input: RestoreInput,
): Promise<Applied> {
  const ctx = { trx, ontology, outbox, snapshots, source, input };
  switch (snapshot.target_type) {
    case "entity":
      return restoreEntity(ctx, snapshot);
    case "relation":
      return restoreRelation(ctx, snapshot);
    case "fact":
      return restoreFact(ctx, snapshot);
    case "event":
      return restoreEvent(ctx, snapshot);
  }
}

interface RestoreCtx {
  trx: Transaction<Database>;
  ontology: OntologyPort;
  outbox: IdempotentOutboxWriter;
  snapshots: ReturnType<typeof createGraphObjectSnapshotReader>;
  source: SourceRecord;
  input: RestoreInput;
}

function invalid(errors: ValidationError[]): never {
  throw new RestoreRollback({ status: "invalid", errors: errors.map(validationErrorToWire) });
}

function conflict(reason: string): never {
  throw new RestoreRollback({ status: "conflict", reason });
}

/** Lock the live target row by public id within the record's org+namespace. */
async function lockTarget(
  trx: Transaction<Database>,
  table: string,
  orgId: Id,
  namespaceId: Id,
  publicId: string,
): Promise<{ id: Id; version: number } | undefined> {
  const result = await sql<{ id: string; version: number }>`
    select id, version from ${sql.table(table)}
    where public_id = ${publicId} and org_id = ${orgId} and namespace_id = ${namespaceId}
    for update
  `.execute(trx);
  const row = result.rows[0];
  return row === undefined ? undefined : { id: Number(row.id), version: row.version };
}

/**
 * Endpoint lookup for relation/fact/event restore. Deliberately does NOT follow
 * merge chains (M2): a merged endpoint fails closed as a conflict rather than
 * silently redirecting the restored object onto another entity.
 */
async function resolveSubject(
  trx: Transaction<Database>,
  orgId: Id,
  namespaceId: Id,
  publicId: string,
): Promise<{ id: Id; classKey: string | null } | undefined> {
  const result = await sql<{ id: string; class_key: string | null }>`
    select e.id, c.class_key
    from entities e
    left join ontology_classes c on c.id = e.class_id
    where e.public_id = ${publicId}
      and e.org_id = ${orgId}
      and e.namespace_id = ${namespaceId}
      and e.merged_into is null
  `.execute(trx);
  const row = result.rows[0];
  return row === undefined ? undefined : { id: Number(row.id), classKey: row.class_key };
}

async function restoreEntity(
  ctx: RestoreCtx,
  snapshot: Extract<GraphObjectSnapshot, { target_type: "entity" }>,
): Promise<Applied> {
  const { trx, ontology, outbox, snapshots, source, input } = ctx;
  const namespaceId = source.namespaceId;
  const existing = await lockTarget(trx, "entities", input.orgId, namespaceId, snapshot.public_id);
  const bound = (await ontology.effectiveView(namespaceId)) !== undefined;
  let classKey = snapshot.class_key;
  if (bound) {
    const cls = await ontology.resolveClass(namespaceId, { classId: snapshot.class_id });
    if (cls === undefined) {
      invalid([{ code: "unknown_class", field: "class", objectType: "entity" }]);
    }
    classKey = cls!.classKey;
    const validation = await ontology.validateEntity({
      namespaceId,
      classKey,
      properties: snapshot.properties,
      ...(existing === undefined ? {} : { entityId: existing.id }),
    });
    if (validation.errors.length > 0) invalid(validation.errors);
  }
  const normalized = normalizeEntityName(snapshot.name);
  const duplicate = await sql<{ id: string }>`
    select id from entities
    where namespace_id = ${namespaceId}
      and class_id = ${snapshot.class_id}
      and normalized_name = ${normalized}
      and merged_into is null
      ${existing === undefined ? sql`` : sql`and id <> ${existing.id}`}
    limit 1
  `.execute(trx);
  if (duplicate.rows.length > 0) conflict("entity_name_conflict");
  const eovId = await boundEovIdOrNull(ontology, namespaceId);
  const before = existing === undefined ? null : await snapshots.entity(input.orgId, existing.id);
  let targetId: Id;
  let version: number;
  if (existing !== undefined) {
    // merged_into stays untouched (M2): a still-merged row keeps its redirect.
    const updated = await sql<{ version: number }>`
      update entities set
        class_id = ${snapshot.class_id}, class_key = ${classKey},
        canonical_name = ${snapshot.name}, normalized_name = ${normalized},
        properties = ${JSON.stringify(snapshot.properties)}::jsonb,
        visibility = ${snapshot.visibility}, confidence = ${snapshot.confidence},
        status = ${snapshot.status},
        effective_ontology_version_id = coalesce(${eovId}, effective_ontology_version_id),
        version = version + 1, updated_at = now()
      where id = ${existing.id}
      returning version
    `.execute(trx);
    version = updated.rows[0]!.version;
    targetId = existing.id;
    await syncEntityAliases(trx, input.orgId, namespaceId, targetId, snapshot.aliases);
    await outbox.appendIdempotent(
      trx,
      entityUpdatedEvent({ id: targetId, orgId: input.orgId, namespaceId, version }),
    );
  } else {
    version = snapshot.version + 1;
    const inserted = await sql<{ id: string }>`
      insert into entities (
        public_id, org_id, namespace_id, class_id, class_key, canonical_name, normalized_name,
        properties, visibility, confidence, created_by, status, version,
        effective_ontology_version_id
      ) values (
        ${snapshot.public_id}, ${input.orgId}, ${namespaceId}, ${snapshot.class_id}, ${classKey},
        ${snapshot.name}, ${normalized}, ${JSON.stringify(snapshot.properties)}::jsonb,
        ${snapshot.visibility}, ${snapshot.confidence}, ${input.actorId}, ${snapshot.status},
        ${version}, ${eovId}
      )
      on conflict (namespace_id, class_id, normalized_name) where merged_into is null do nothing
      returning id
    `.execute(trx);
    const row = inserted.rows[0];
    if (row === undefined) conflict("entity_name_conflict");
    targetId = Number(row!.id);
    await syncEntityAliases(trx, input.orgId, namespaceId, targetId, snapshot.aliases);
    await bindEvidence(trx, input.orgId, namespaceId, source.evidenceIds, "entity", targetId);
    await outbox.appendIdempotent(
      trx,
      entityCreatedEvent({ id: targetId, orgId: input.orgId, namespaceId, version }),
    );
  }
  const after = await snapshots.entity(input.orgId, targetId);
  return { targetId, version, before, after };
}

/**
 * Sync entity_aliases to the snapshot set (mirrors EntityService.replaceAliasesIn):
 * survivors keep their public id/source, missing aliases are inserted with the
 * snapshot's source, extras are removed. A normalized alias held by ANOTHER
 * entity is a conflict — restore never steals aliases across entities.
 */
async function syncEntityAliases(
  trx: Transaction<Database>,
  orgId: Id,
  namespaceId: Id,
  entityId: Id,
  aliases: ReadonlyArray<{ alias: string; source: string }>,
): Promise<void> {
  const desired = new Map<string, { alias: string; source: string }>();
  for (const alias of aliases) {
    const normalized = normalizeEntityName(alias.alias);
    if (normalized === "" || desired.has(normalized)) continue;
    desired.set(normalized, alias);
  }
  const current = await sql<{ id: string; normalized_alias: string }>`
    select id, normalized_alias from entity_aliases where entity_id = ${entityId}
  `.execute(trx);
  const held = new Set(current.rows.map((r) => r.normalized_alias));
  for (const row of current.rows) {
    if (!desired.has(row.normalized_alias)) {
      await sql`delete from entity_aliases where id = ${row.id}`.execute(trx);
    }
  }
  for (const [normalized, alias] of desired) {
    if (held.has(normalized)) continue;
    const inserted = await sql<{ id: string }>`
      insert into entity_aliases (
        public_id, org_id, namespace_id, entity_id, alias, normalized_alias, source
      ) values (
        ${createId()}, ${orgId}, ${namespaceId}, ${entityId},
        ${alias.alias}, ${normalized}, ${alias.source}
      )
      on conflict (namespace_id, normalized_alias) do nothing
      returning id
    `.execute(trx);
    if (inserted.rows.length === 0) conflict("entity_alias_conflict");
  }
}

async function restoreRelation(
  ctx: RestoreCtx,
  snapshot: Extract<GraphObjectSnapshot, { target_type: "relation" }>,
): Promise<Applied> {
  const { trx, ontology, outbox, snapshots, source, input } = ctx;
  const namespaceId = source.namespaceId;
  const existing = await lockTarget(trx, "relations", input.orgId, namespaceId, snapshot.public_id);
  const subject = await resolveSubject(trx, input.orgId, namespaceId, snapshot.subject_public_id);
  const object = await resolveSubject(trx, input.orgId, namespaceId, snapshot.object_public_id);
  if (subject === undefined || object === undefined) conflict("relation_endpoint_missing");
  if (subject!.id === object!.id) conflict("relation_self_loop");
  const bound = (await ontology.effectiveView(namespaceId)) !== undefined;
  let relationKey = snapshot.relation_key;
  if (bound) {
    const ref = await ontology.resolveRelationType(namespaceId, {
      relationTypeId: snapshot.relation_type_id,
    });
    if (ref === undefined) {
      invalid([{ code: "unknown_relation_type", field: "type", objectType: "relation" }]);
    }
    relationKey = ref!.relationKey;
    const validation = await ontology.validateRelation({
      namespaceId,
      relationKey,
      subjectClassKey: subject!.classKey,
      objectClassKey: object!.classKey,
      subjectId: subject!.id,
      objectId: object!.id,
      ...(existing === undefined ? {} : { excludeRelationId: existing.id }),
    });
    if (validation.errors.length > 0) invalid(validation.errors);
  }
  const duplicate = await sql<{ id: string }>`
    select id from relations
    where namespace_id = ${namespaceId}
      and subject_id = ${subject!.id}
      and object_id = ${object!.id}
      and relation_type_id = ${snapshot.relation_type_id}
      and status = 'published'
      and (valid_to is null or valid_to > now())
      ${existing === undefined ? sql`` : sql`and id <> ${existing.id}`}
    limit 1
  `.execute(trx);
  if (duplicate.rows.length > 0) conflict("relation_duplicate");
  const eovId = await boundEovIdOrNull(ontology, namespaceId);
  const validFrom = new Date(snapshot.valid_from);
  const validTo = snapshot.valid_to === null ? null : new Date(snapshot.valid_to);
  const before = existing === undefined ? null : await snapshots.relation(input.orgId, existing.id);
  let targetId: Id;
  let version: number;
  if (existing !== undefined) {
    const updated = await sql<{ version: number }>`
      update relations set
        subject_id = ${subject!.id}, object_id = ${object!.id},
        relation_type_id = ${snapshot.relation_type_id}, relation_key = ${relationKey},
        properties = ${JSON.stringify(snapshot.properties)}::jsonb,
        valid_from = ${validFrom}, valid_to = ${validTo},
        visibility = ${snapshot.visibility}, confidence = ${snapshot.confidence},
        status = ${snapshot.status},
        effective_ontology_version_id = coalesce(${eovId}, effective_ontology_version_id),
        version = version + 1, updated_at = now()
      where id = ${existing.id}
      returning version
    `.execute(trx);
    version = updated.rows[0]!.version;
    targetId = existing.id;
    await outbox.appendIdempotent(
      trx,
      relationUpdatedEvent({ id: targetId, orgId: input.orgId, namespaceId, version }),
    );
  } else {
    version = snapshot.version + 1;
    const inserted = await sql<{ id: string }>`
      insert into relations (
        public_id, org_id, namespace_id, subject_id, relation_type_id, relation_key, object_id,
        properties, valid_from, valid_to, visibility, confidence, created_by, status, version,
        effective_ontology_version_id
      ) values (
        ${snapshot.public_id}, ${input.orgId}, ${namespaceId}, ${subject!.id},
        ${snapshot.relation_type_id}, ${relationKey}, ${object!.id},
        ${JSON.stringify(snapshot.properties)}::jsonb, ${validFrom}, ${validTo},
        ${snapshot.visibility}, ${snapshot.confidence}, ${input.actorId}, ${snapshot.status},
        ${version}, ${eovId}
      )
      returning id
    `.execute(trx);
    targetId = Number(inserted.rows[0]!.id);
    await bindEvidence(trx, input.orgId, namespaceId, source.evidenceIds, "relation", targetId);
    await outbox.appendIdempotent(
      trx,
      relationCreatedEvent({ id: targetId, orgId: input.orgId, namespaceId, version }),
    );
  }
  const after = await snapshots.relation(input.orgId, targetId);
  return { targetId, version, before, after };
}

async function restoreFact(
  ctx: RestoreCtx,
  snapshot: Extract<GraphObjectSnapshot, { target_type: "fact" }>,
): Promise<Applied> {
  const { trx, ontology, outbox, snapshots, source, input } = ctx;
  const namespaceId = source.namespaceId;
  const existing = await lockTarget(trx, "facts", input.orgId, namespaceId, snapshot.public_id);
  const subject = await resolveSubject(trx, input.orgId, namespaceId, snapshot.subject_public_id);
  if (subject === undefined) conflict("fact_subject_missing");
  const value = parseFactValue(snapshot.value);
  if (value === undefined) {
    invalid([{ code: "type_mismatch", field: "value", objectType: "fact" }]);
  }
  const validFrom = new Date(snapshot.valid_from);
  const validTo = snapshot.valid_to === null ? null : new Date(snapshot.valid_to);
  const bound = (await ontology.effectiveView(namespaceId)) !== undefined;
  let eovId = await boundEovIdOrNull(ontology, namespaceId);
  let propertyKey: string | null = snapshot.property_key;
  let propertyId: Id | null = snapshot.property_id;
  if (bound) {
    const property = await ontology.resolveFactProperty(namespaceId, subject!.classKey ?? "", snapshot.predicate);
    if (property === undefined) {
      invalid([{ code: "unknown_property", field: "predicate", objectType: "fact" }]);
    }
    eovId = property!.eovId;
    propertyKey = property!.propertyKey;
    propertyId = property!.propertyId;
    const validation = await ontology.validateFact({
      namespaceId,
      subjectClassKey: subject!.classKey ?? "",
      predicate: snapshot.predicate,
      value: value!,
      subjectId: subject!.id,
      validFrom,
      validTo,
      ...(existing === undefined ? {} : { excludeFactId: existing.id }),
    });
    if (validation.errors.length > 0) invalid(validation.errors);
  }
  const objectValue = formatFactValue(value!);
  const overlap = await sql<{ id: string }>`
    select id from facts
    where org_id = ${input.orgId}
      and namespace_id = ${namespaceId}
      and subject_id = ${subject!.id}
      and predicate = ${snapshot.predicate}
      and status = 'published'
      ${validTo === null ? sql`` : sql`and valid_from < ${validTo}`}
      and (valid_to is null or valid_to > ${validFrom})
      and (object_type <> ${value!.type} or object_value <> ${objectValue})
      ${existing === undefined ? sql`` : sql`and id <> ${existing.id}`}
    limit 1
  `.execute(trx);
  if (overlap.rows.length > 0) conflict("fact_overlap");
  const now = (await sql<{ now: Date }>`select clock_timestamp() as now`.execute(trx)).rows[0]!.now;
  const typed = factColumns(value!);
  const before = existing === undefined ? null : await snapshots.fact(input.orgId, existing.id);
  const store = new PostgresEntityRevisionStore(trx);
  let targetId: Id;
  let version: number;
  if (existing !== undefined) {
    const updated = await sql<{ version: number }>`
      update facts set
        subject_id = ${subject!.id}, object_type = ${value!.type}::varchar,
        object_value = ${objectValue}::text,
        effective_ontology_version_id = coalesce(${eovId}, effective_ontology_version_id),
        property_key = ${propertyKey}, property_id = ${propertyId},
        valid_from = ${validFrom}, valid_to = ${validTo},
        visibility = ${snapshot.visibility}, confidence = ${snapshot.confidence},
        status = ${snapshot.status}, recorded_at = ${now}, updated_by = ${input.actorId},
        version = version + 1, updated_at = now()
      where id = ${existing.id}
      returning version
    `.execute(trx);
    version = updated.rows[0]!.version;
    targetId = existing.id;
    await sql`
      update fact_values set
        value_type = ${value!.type}::varchar, text_value = ${typed.text}::text,
        number_value = ${typed.number}::numeric, time_value = ${typed.time}::timestamptz,
        bool_value = ${typed.bool}::boolean
      where fact_id = ${targetId}
    `.execute(trx);
    await store.appendRevision(trx, {
      orgId: input.orgId,
      namespaceId,
      targetType: "fact",
      targetId,
      effectiveFrom: validFrom.toISOString(),
      effectiveTo: validTo === null ? null : validTo.toISOString(),
      value: value!,
      changeKind: "restore",
      actorId: input.actorId,
      eovId,
      reason: input.reason,
      recordedAt: now.toISOString(),
    });
    await outbox.appendIdempotent(
      trx,
      factUpdatedEvent({ id: targetId, orgId: input.orgId, namespaceId, version }, "restore"),
    );
  } else {
    version = snapshot.version + 1;
    const inserted = await sql<{ id: string }>`
      with inserted as (
        insert into facts (
          public_id, org_id, namespace_id, subject_id, predicate,
          effective_ontology_version_id, property_key, property_id, object_type, object_value,
          valid_from, valid_to, recorded_at, visibility, confidence, created_by, status, version
        ) values (
          ${snapshot.public_id}, ${input.orgId}, ${namespaceId}, ${subject!.id}, ${snapshot.predicate},
          ${eovId}, ${propertyKey}, ${propertyId}, ${value!.type}::varchar, ${objectValue}::text,
          ${validFrom}, ${validTo}, ${now}, ${snapshot.visibility}, ${snapshot.confidence},
          ${input.actorId}, ${snapshot.status}, ${version}
        )
        returning id
      ), stored_value as (
        insert into fact_values (fact_id, value_type, text_value, number_value, time_value, bool_value)
        select inserted.id, ${value!.type}::varchar, ${typed.text}::text,
               ${typed.number}::numeric, ${typed.time}::timestamptz, ${typed.bool}::boolean
        from inserted
        returning fact_id
      )
      select id from inserted
    `.execute(trx);
    targetId = Number(inserted.rows[0]!.id);
    await store.appendRevision(trx, {
      orgId: input.orgId,
      namespaceId,
      targetType: "fact",
      targetId,
      effectiveFrom: validFrom.toISOString(),
      effectiveTo: validTo === null ? null : validTo.toISOString(),
      value: value!,
      changeKind: "restore",
      actorId: input.actorId,
      eovId,
      reason: input.reason,
      recordedAt: now.toISOString(),
    });
    await bindEvidence(trx, input.orgId, namespaceId, source.evidenceIds, "fact", targetId);
    await outbox.appendIdempotent(
      trx,
      factPublishedEvent({ id: targetId, orgId: input.orgId, namespaceId, version }),
    );
  }
  const after = await snapshots.fact(input.orgId, targetId);
  return { targetId, version, before, after };
}

async function restoreEvent(
  ctx: RestoreCtx,
  snapshot: Extract<GraphObjectSnapshot, { target_type: "event" }>,
): Promise<Applied> {
  const { trx, ontology, outbox, snapshots, source, input } = ctx;
  const namespaceId = source.namespaceId;
  const existing = await lockTarget(trx, "events", input.orgId, namespaceId, snapshot.public_id);
  const subject = await resolveSubject(trx, input.orgId, namespaceId, snapshot.subject_public_id);
  if (subject === undefined) conflict("event_subject_missing");
  const occurredAt = new Date(snapshot.occurred_at);
  const eovId = await boundEovIdOrNull(ontology, namespaceId);
  const now = (await sql<{ now: Date }>`select clock_timestamp() as now`.execute(trx)).rows[0]!.now;
  const before = existing === undefined ? null : await snapshots.event(input.orgId, existing.id);
  const store = new PostgresEntityRevisionStore(trx);
  let targetId: Id;
  let version: number;
  if (existing !== undefined) {
    const updated = await sql<{ version: number }>`
      update events set
        subject_id = ${subject!.id}, event_type = ${snapshot.event_type}, occurred_at = ${occurredAt},
        effective_ontology_version_id = coalesce(${eovId}, effective_ontology_version_id),
        properties = ${JSON.stringify(snapshot.properties)}::jsonb,
        visibility = ${snapshot.visibility}, confidence = ${snapshot.confidence},
        status = ${snapshot.status}, recorded_at = ${now}, updated_by = ${input.actorId},
        version = version + 1, updated_at = now()
      where id = ${existing.id}
      returning version
    `.execute(trx);
    version = updated.rows[0]!.version;
    targetId = existing.id;
    await store.appendRevision(trx, {
      orgId: input.orgId,
      namespaceId,
      targetType: "event",
      targetId,
      effectiveFrom: occurredAt.toISOString(),
      effectiveTo: null,
      value: snapshot.properties,
      changeKind: "restore",
      actorId: input.actorId,
      eovId,
      reason: input.reason,
      recordedAt: now.toISOString(),
    });
    await outbox.appendIdempotent(
      trx,
      eventUpdatedEvent({ id: targetId, orgId: input.orgId, namespaceId, version }, "restore"),
    );
  } else {
    version = snapshot.version + 1;
    const inserted = await sql<{ id: string }>`
      insert into events (
        public_id, org_id, namespace_id, event_type, subject_id, occurred_at,
        effective_ontology_version_id, properties, recorded_at, confidence,
        visibility, created_by, status, version
      ) values (
        ${snapshot.public_id}, ${input.orgId}, ${namespaceId}, ${snapshot.event_type},
        ${subject!.id}, ${occurredAt}, ${eovId}, ${JSON.stringify(snapshot.properties)}::jsonb,
        ${now}, ${snapshot.confidence}, ${snapshot.visibility}, ${input.actorId},
        ${snapshot.status}, ${version}
      )
      returning id
    `.execute(trx);
    targetId = Number(inserted.rows[0]!.id);
    await store.appendRevision(trx, {
      orgId: input.orgId,
      namespaceId,
      targetType: "event",
      targetId,
      effectiveFrom: occurredAt.toISOString(),
      effectiveTo: null,
      value: snapshot.properties,
      changeKind: "restore",
      actorId: input.actorId,
      eovId,
      reason: input.reason,
      recordedAt: now.toISOString(),
    });
    await bindEvidence(trx, input.orgId, namespaceId, source.evidenceIds, "event", targetId);
    await outbox.appendIdempotent(
      trx,
      eventPublishedEvent({ id: targetId, orgId: input.orgId, namespaceId, version }),
    );
  }
  const after = await snapshots.event(input.orgId, targetId);
  return { targetId, version, before, after };
}

/** Evidence copy for recreated rows; scoped to the record's org+namespace. */
async function bindEvidence(
  trx: Transaction<Database>,
  orgId: Id,
  namespaceId: Id,
  evidenceIds: Id[],
  targetType: TargetType,
  targetId: Id,
): Promise<void> {
  if (evidenceIds.length === 0) return;
  await sql`
    insert into evidence_links (evidence_id, target_type, target_id, relation)
    select e.id, ${targetType}, ${targetId}, 'supports'
    from evidences e
    where e.org_id = ${orgId}
      and e.namespace_id = ${namespaceId}
      and e.id = any(${evidenceIds}::bigint[])
    on conflict (evidence_id, target_type, target_id, relation) do nothing
  `.execute(trx);
}

const RECORD_SELECT = sql`
  select pr.id, pr.public_id, pr.org_id, pr.namespace_id,
         pr.target_type, pr.target_id, pr.target_public_id, pr.version, pr.action,
         pr.published_by, u.public_id as changed_by_public_id,
         pr.evidence_ids, pr.reason, pr.created_at,
         pr.snapshot_before, pr.snapshot_after,
         pr.effective_ontology_version_id, eov.public_id as effective_ontology_public_id,
         pr.actor_type, pr.auto, pr.policy_hash,
         pr.restored_from, src.public_id as restored_from_public_id
  from publish_records pr
  left join users u on u.id = pr.published_by
  left join ontology_effective_versions eov on eov.id = pr.effective_ontology_version_id
  left join publish_records src on src.id = pr.restored_from
`;

async function readRecord(trx: Transaction<Database>, id: Id): Promise<RestoredRecord> {
  const result = await sql<{
    id: string;
    public_id: string;
    org_id: string;
    namespace_id: string;
    target_type: string;
    target_id: string;
    target_public_id: string;
    version: number;
    action: string;
    published_by: string | null;
    changed_by_public_id: string | null;
    evidence_ids: string[];
    reason: string;
    created_at: Date;
    snapshot_before: GraphObjectSnapshot | null;
    snapshot_after: GraphObjectSnapshot | null;
    effective_ontology_version_id: string | null;
    effective_ontology_public_id: string | null;
    actor_type: string;
    auto: boolean;
    policy_hash: string | null;
    restored_from: string | null;
    restored_from_public_id: string | null;
  }>`
    ${RECORD_SELECT} where pr.id = ${id}
  `.execute(trx);
  const row = result.rows[0]!;
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    targetType: row.target_type as TargetType,
    targetId: Number(row.target_id),
    targetPublicId: row.target_public_id,
    version: row.version,
    action: row.action as RestoredRecord["action"],
    publishedBy: row.published_by === null ? null : Number(row.published_by),
    changedByPublicId: row.changed_by_public_id,
    evidenceIds: row.evidence_ids.map(Number),
    reason: row.reason,
    createdAt: row.created_at,
    snapshotBefore: row.snapshot_before,
    snapshotAfter: row.snapshot_after,
    effectiveOntologyVersionId:
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id),
    effectiveOntologyPublicId: row.effective_ontology_public_id,
    actorType: row.actor_type as PublishRecordActorType,
    auto: row.auto,
    policyHash: row.policy_hash,
    restoredFrom: row.restored_from === null ? null : Number(row.restored_from),
    restoredFromPublicId: row.restored_from_public_id,
  };
}
