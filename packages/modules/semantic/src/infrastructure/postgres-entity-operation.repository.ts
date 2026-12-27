import { sql, type RawBuilder } from "kysely";
import {
  AppError,
  withPublicIdRetry,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { Id } from "@corekg/shared";
import {
  OPERATION_STATE_SCHEMA_VERSION,
  type ChangeAction,
  type EntityOperation,
  type EntityOperationChange,
  type EntityOperationStatus,
  type EntityOperationTargetType,
  type EntityOperationType,
  type OperationObjectState,
  type RevertStatus,
} from "../domain/entity-operations.js";
import type {
  ChangeProjection,
  EntityOperationRepository,
  EntityOperationRunOptions,
  EntityOperationScope,
  EntityOperationTransactions,
  NewOperation,
  NewOperationChange,
  OperationHistoryEntry,
  OperationProjection,
  TargetState,
} from "../application/entity-operation-ports.js";
import { PostgresEntityRepository } from "./postgres-entity.repository.js";
import { PostgresResolutionRepository } from "./postgres-resolution.repository.js";

const TABLES: Record<EntityOperationTargetType, string> = {
  entity: "entities",
  relation: "relations",
  fact: "facts",
  event: "events",
  alias: "entity_aliases",
  evidence_link: "evidence_links",
};

function table(targetType: EntityOperationTargetType): RawBuilder<unknown> {
  return sql.table(TABLES[targetType]);
}

interface OperationRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  operation_type: EntityOperationType;
  status: EntityOperationStatus;
  idempotency_key: string;
  actor_id: string | null;
  actor_type: string;
  reason: string;
  before_snapshot: OperationObjectState | null;
  after_snapshot: OperationObjectState | null;
  reverses_operation_id: string | null;
  retry_of_operation_id: string | null;
  reverted_by_operation_id: string | null;
  revert_status: RevertStatus;
  revert_summary: Record<string, unknown> | null;
  created_at: Date;
}

const OPERATION_COLUMNS = sql`
  id, public_id, org_id, namespace_id, operation_type, status, idempotency_key,
  actor_id, actor_type, reason, before_snapshot, after_snapshot,
  reverses_operation_id, retry_of_operation_id, reverted_by_operation_id,
  revert_status, revert_summary, created_at
`;

function toOperation(row: OperationRow): EntityOperation {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    operationType: row.operation_type,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    actorId: row.actor_id === null ? null : Number(row.actor_id),
    actorType: row.actor_type,
    reason: row.reason,
    beforeSnapshot: row.before_snapshot,
    afterSnapshot: row.after_snapshot,
    reversesOperationId: row.reverses_operation_id === null ? null : Number(row.reverses_operation_id),
    retryOfOperationId: row.retry_of_operation_id === null ? null : Number(row.retry_of_operation_id),
    revertedByOperationId:
      row.reverted_by_operation_id === null ? null : Number(row.reverted_by_operation_id),
    revertStatus: row.revert_status,
    revertSummary: row.revert_summary,
    createdAt: row.created_at,
  };
}

interface ChangeRow {
  id: string;
  operation_id: string;
  target_type: EntityOperationTargetType;
  target_id: string;
  target_public_id: string;
  change_action: ChangeAction;
  before_state: OperationObjectState | null;
  after_state: OperationObjectState | null;
  before_version: string | null;
  after_version: string | null;
  revert_status: RevertStatus;
  revert_result: Record<string, unknown> | null;
  created_at: Date;
}

const CHANGE_COLUMNS = sql`
  id, operation_id, target_type, target_id, target_public_id, change_action,
  before_state, after_state, before_version, after_version, revert_status,
  revert_result, created_at
`;

function toChange(row: ChangeRow): EntityOperationChange {
  return {
    id: Number(row.id),
    operationId: Number(row.operation_id),
    targetType: row.target_type,
    targetId: Number(row.target_id),
    targetPublicId: row.target_public_id,
    changeAction: row.change_action,
    beforeState: row.before_state,
    afterState: row.after_state,
    beforeVersion: row.before_version === null ? null : Number(row.before_version),
    afterVersion: row.after_version === null ? null : Number(row.after_version),
    revertStatus: row.revert_status,
    revertResult: row.revert_result,
    createdAt: row.created_at,
  };
}

// Timestamps are read as ISO text (to_jsonb) so PostgreSQL microseconds survive
// the snapshot round-trip; JS Date would truncate them to milliseconds.
function iso(value: string | null): string | null {
  return value;
}

function numeric(value: string | null): number | null {
  return value === null ? null : Number(value);
}

function state(fields: Record<string, unknown>): OperationObjectState {
  return { schemaVersion: OPERATION_STATE_SCHEMA_VERSION, ...fields };
}

interface EntityStateRow {
  id: string;
  public_id: string;
  canonical_name: string;
  normalized_name: string;
  properties: Record<string, unknown>;
  visibility: string;
  confidence: string | null;
  status: string;
  version: number;
  class_key: string | null;
  merged_into_public_id: string | null;
  eov_public_id: string | null;
  created_at: string;
  updated_at: string;
}

const ENTITY_STATE_SELECT = sql`
  e.id, e.public_id, e.canonical_name, e.normalized_name, e.properties, e.visibility,
  e.confidence, e.status, e.version, e.class_key,
  m.public_id as merged_into_public_id, eo.public_id as eov_public_id,
  to_jsonb(e.created_at)#>>'{}' as created_at, to_jsonb(e.updated_at)#>>'{}' as updated_at
`;
const ENTITY_STATE_FROM = sql`
  from entities e
  left join entities m on m.id = e.merged_into
  left join ontology_effective_versions eo on eo.id = e.effective_ontology_version_id
`;

function entityState(row: EntityStateRow): OperationObjectState {
  return state({
    publicId: row.public_id,
    canonicalName: row.canonical_name,
    normalizedName: row.normalized_name,
    properties: row.properties,
    visibility: row.visibility,
    confidence: numeric(row.confidence),
    status: row.status,
    version: row.version,
    classKey: row.class_key,
    mergedIntoPublicId: row.merged_into_public_id,
    effectiveOntologyVersionPublicId: row.eov_public_id,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  });
}

interface RelationStateRow {
  id: string;
  public_id: string;
  subject_public_id: string;
  object_public_id: string;
  relation_type_id: string;
  relation_key: string | null;
  properties: Record<string, unknown>;
  valid_from: string;
  valid_to: string | null;
  visibility: string;
  confidence: string | null;
  status: string;
  version: number;
  eov_public_id: string | null;
  created_at: string;
  updated_at: string;
}

const RELATION_STATE_SELECT = sql`
  r.id, r.public_id, s.public_id as subject_public_id, o.public_id as object_public_id,
  r.relation_type_id, r.relation_key, r.properties,
  to_jsonb(r.valid_from)#>>'{}' as valid_from, to_jsonb(r.valid_to)#>>'{}' as valid_to,
  r.visibility, r.confidence, r.status, r.version, eo.public_id as eov_public_id,
  to_jsonb(r.created_at)#>>'{}' as created_at, to_jsonb(r.updated_at)#>>'{}' as updated_at
`;
const RELATION_STATE_FROM = sql`
  from relations r
  join entities s on s.id = r.subject_id
  join entities o on o.id = r.object_id
  left join ontology_effective_versions eo on eo.id = r.effective_ontology_version_id
`;

function relationState(row: RelationStateRow): OperationObjectState {
  return state({
    publicId: row.public_id,
    subjectPublicId: row.subject_public_id,
    objectPublicId: row.object_public_id,
    relationTypeId: Number(row.relation_type_id),
    relationKey: row.relation_key,
    properties: row.properties,
    validFrom: iso(row.valid_from),
    validTo: iso(row.valid_to),
    visibility: row.visibility,
    confidence: numeric(row.confidence),
    status: row.status,
    version: row.version,
    effectiveOntologyVersionPublicId: row.eov_public_id,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  });
}

interface FactStateRow {
  id: string;
  public_id: string;
  subject_public_id: string;
  predicate: string;
  property_key: string | null;
  object_type: string;
  object_value: string;
  value_type: string;
  text_value: string | null;
  number_value: string | null;
  time_value: string | null;
  bool_value: boolean | null;
  valid_from: string;
  valid_to: string | null;
  recorded_at: string;
  visibility: string;
  confidence: string | null;
  status: string;
  version: number;
  eov_public_id: string | null;
  created_at: string;
  updated_at: string;
}

const FACT_STATE_SELECT = sql`
  f.id, f.public_id, e.public_id as subject_public_id, f.predicate, f.property_key,
  f.object_type, f.object_value, v.value_type, v.text_value, v.number_value,
  to_jsonb(v.time_value)#>>'{}' as time_value, v.bool_value,
  to_jsonb(f.valid_from)#>>'{}' as valid_from, to_jsonb(f.valid_to)#>>'{}' as valid_to,
  to_jsonb(f.recorded_at)#>>'{}' as recorded_at, f.visibility,
  f.confidence, f.status, f.version, eo.public_id as eov_public_id,
  to_jsonb(f.created_at)#>>'{}' as created_at, to_jsonb(f.updated_at)#>>'{}' as updated_at
`;
const FACT_STATE_FROM = sql`
  from facts f
  join fact_values v on v.fact_id = f.id
  join entities e on e.id = f.subject_id
  left join ontology_effective_versions eo on eo.id = f.effective_ontology_version_id
`;

function factValue(row: FactStateRow): { type: string; value: unknown } {
  switch (row.value_type) {
    case "string":
      return { type: "string", value: row.text_value ?? "" };
    case "number":
      return { type: "number", value: Number(row.number_value ?? 0) };
    case "time":
      return { type: "time", value: iso(row.time_value) };
    case "bool":
      return { type: "bool", value: row.bool_value === true };
    default:
      throw new AppError("internal_error", 500, `unknown fact value type: ${row.value_type}`);
  }
}

function factState(row: FactStateRow): OperationObjectState {
  return state({
    publicId: row.public_id,
    subjectPublicId: row.subject_public_id,
    predicate: row.predicate,
    propertyKey: row.property_key,
    objectType: row.object_type,
    objectValue: row.object_value,
    value: factValue(row),
    validFrom: iso(row.valid_from),
    validTo: iso(row.valid_to),
    recordedAt: iso(row.recorded_at),
    visibility: row.visibility,
    confidence: numeric(row.confidence),
    status: row.status,
    version: row.version,
    effectiveOntologyVersionPublicId: row.eov_public_id,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  });
}

interface EventStateRow {
  id: string;
  public_id: string;
  subject_public_id: string;
  event_type: string;
  occurred_at: string;
  recorded_at: string;
  properties: Record<string, unknown>;
  visibility: string;
  confidence: string | null;
  status: string;
  version: number;
  eov_public_id: string | null;
  created_at: string;
  updated_at: string;
}

const EVENT_STATE_SELECT = sql`
  x.id, x.public_id, s.public_id as subject_public_id, x.event_type,
  to_jsonb(x.occurred_at)#>>'{}' as occurred_at, to_jsonb(x.recorded_at)#>>'{}' as recorded_at,
  x.properties, x.visibility, x.confidence, x.status, x.version,
  eo.public_id as eov_public_id,
  to_jsonb(x.created_at)#>>'{}' as created_at, to_jsonb(x.updated_at)#>>'{}' as updated_at
`;
const EVENT_STATE_FROM = sql`
  from events x
  join entities s on s.id = x.subject_id
  left join ontology_effective_versions eo on eo.id = x.effective_ontology_version_id
`;

function eventState(row: EventStateRow): OperationObjectState {
  return state({
    publicId: row.public_id,
    subjectPublicId: row.subject_public_id,
    eventType: row.event_type,
    occurredAt: iso(row.occurred_at),
    recordedAt: iso(row.recorded_at),
    properties: row.properties,
    visibility: row.visibility,
    confidence: numeric(row.confidence),
    status: row.status,
    version: row.version,
    effectiveOntologyVersionPublicId: row.eov_public_id,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  });
}

interface AliasStateRow {
  id: string;
  public_id: string;
  entity_public_id: string;
  alias: string;
  normalized_alias: string;
  source: string;
  created_at: string;
}

const ALIAS_STATE_SELECT = sql`
  a.id, a.public_id, e.public_id as entity_public_id, a.alias, a.normalized_alias,
  a.source, to_jsonb(a.created_at)#>>'{}' as created_at
`;
const ALIAS_STATE_FROM = sql`
  from entity_aliases a join entities e on e.id = a.entity_id
`;

function aliasState(row: AliasStateRow): OperationObjectState {
  return state({
    publicId: row.public_id,
    entityPublicId: row.entity_public_id,
    alias: row.alias,
    normalizedAlias: row.normalized_alias,
    source: row.source,
    createdAt: iso(row.created_at),
  });
}

interface LinkStateRow {
  id: string;
  evidence_public_id: string;
  target_type: string;
  target_public_id: string | null;
  relation: string;
  created_at: string;
}

const LINK_STATE_SELECT = sql`
  l.id, evd.public_id as evidence_public_id, l.target_type, l.relation,
  to_jsonb(l.created_at)#>>'{}' as created_at,
  case l.target_type
    when 'entity' then (select public_id from entities where id = l.target_id)
    when 'relation' then (select public_id from relations where id = l.target_id)
    when 'fact' then (select public_id from facts where id = l.target_id)
    when 'event' then (select public_id from events where id = l.target_id)
    when 'passage' then (select public_id from passages where id = l.target_id)
  end as target_public_id
`;
const LINK_STATE_FROM = sql`
  from evidence_links l join evidences evd on evd.id = l.evidence_id
`;

function linkState(row: LinkStateRow): OperationObjectState {
  return state({
    // evidence_links has no public_id of its own; the evidence identifies it.
    evidencePublicId: row.evidence_public_id,
    targetType: row.target_type,
    targetPublicId: row.target_public_id,
    relation: row.relation,
    createdAt: iso(row.created_at),
  });
}

function refId(publicId: unknown, from: string): RawBuilder<unknown> {
  const value = typeof publicId === "string" ? publicId : null;
  return sql`(select id from ${sql.table(from)} where public_id = ${value})`;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nullableStr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

export class PostgresEntityOperationRepository implements EntityOperationRepository {
  constructor(
    private readonly db: Db,
    private readonly outbox: OutboxWriter,
  ) {}

  appendEvent(event: Parameters<OutboxWriter["append"]>[1]): Promise<void> {
    // `db` is the transaction handle inside PostgresEntityOperationTransactions.
    return this.outbox.append(this.db as Parameters<OutboxWriter["append"]>[0], event);
  }

  async deleteLegacyMergeAudit(mergedEntityId: Id): Promise<void> {
    await sql`delete from entity_merges where merged_id = ${mergedEntityId}`.execute(this.db);
  }

  async appendMergeCandidateMappings(
    mergedId: Id,
    canonicalId: Id,
    canonicalPublicId: string,
  ): Promise<void> {
    // Every candidate mapped to the merged entity (any link kind) also maps
    // to the canonical entity; the unique index dedupes repeats.
    await sql`
      insert into candidate_publications (
        candidate_id, target_type, target_id, target_public_id, link_kind, publish_record_id
      )
      select distinct cp.candidate_id, 'entity', ${canonicalId}::bigint, ${canonicalPublicId}, 'merged_into', null::bigint
      from candidate_publications cp
      where cp.target_type = 'entity' and cp.target_id = ${mergedId}
      on conflict (candidate_id, target_type, target_id, link_kind) do nothing
    `.execute(this.db);
  }

  async appendSplitCandidateMappings(
    sourceId: Id,
    targets: Array<{ id: Id; publicId: string }>,
  ): Promise<void> {
    for (const target of targets) {
      if (target.id === sourceId) continue;
      await sql`
        insert into candidate_publications (
          candidate_id, target_type, target_id, target_public_id, link_kind, publish_record_id
        )
        select distinct cp.candidate_id, 'entity', ${target.id}::bigint, ${target.publicId}, 'split_into', null::bigint
        from candidate_publications cp
        where cp.target_type = 'entity' and cp.target_id = ${sourceId}
          and cp.link_kind in ('created', 'updated')
        on conflict (candidate_id, target_type, target_id, link_kind) do nothing
      `.execute(this.db);
    }
  }

  async findOperationScope(publicId: string): Promise<{ orgId: Id; namespaceId: Id } | undefined> {
    const result = await sql<{ org_id: string; namespace_id: string }>`
      select org_id, namespace_id from entity_operations where public_id = ${publicId}
      union all
      select org_id, namespace_id from entity_merges where public_id = ${publicId}
      union all
      select org_id, namespace_id from entity_splits where public_id = ${publicId}
      limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : { orgId: Number(row.org_id), namespaceId: Number(row.namespace_id) };
  }

  async findOperationByPublicId(publicId: string): Promise<EntityOperation | undefined> {
    const result = await sql<OperationRow>`
      select ${OPERATION_COLUMNS} from entity_operations where public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toOperation(row);
  }

  async findOperationByPublicIdForOrg(
    orgId: Id,
    publicId: string,
  ): Promise<EntityOperation | undefined> {
    const result = await sql<OperationRow>`
      select ${OPERATION_COLUMNS} from entity_operations
      where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toOperation(row);
  }

  async findOperationByIdempotencyKey(
    namespaceId: Id,
    key: string,
  ): Promise<EntityOperation | undefined> {
    const result = await sql<OperationRow>`
      select ${OPERATION_COLUMNS} from entity_operations
      where namespace_id = ${namespaceId} and idempotency_key = ${key}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toOperation(row);
  }

  async listOperations(input: {
    orgId: Id;
    namespaceId: Id;
    entityPublicId?: string;
    operationPublicId?: string;
    limit: number;
  }): Promise<OperationHistoryEntry[]> {
    const result = await sql<
      OperationRow & {
        actor_public_id: string | null;
        reverses_operation_public_id: string | null;
        reverted_by_operation_public_id: string | null;
      }
    >`
      select op.id, op.public_id, op.org_id, op.namespace_id, op.operation_type, op.status,
             op.idempotency_key, op.actor_id, op.actor_type, op.reason,
             op.before_snapshot, op.after_snapshot, op.reverses_operation_id,
             op.retry_of_operation_id, op.reverted_by_operation_id,
             op.revert_status, op.revert_summary, op.created_at,
             u.public_id as actor_public_id,
             rev.public_id as reverses_operation_public_id,
             rby.public_id as reverted_by_operation_public_id
      from entity_operations op
      left join users u on u.id = op.actor_id and op.actor_type = 'user'
      left join entity_operations rev on rev.id = op.reverses_operation_id
      left join entity_operations rby on rby.id = op.reverted_by_operation_id
      where op.org_id = ${input.orgId} and op.namespace_id = ${input.namespaceId}
        ${input.operationPublicId !== undefined ? sql`and op.public_id = ${input.operationPublicId}` : sql``}
        ${
          input.entityPublicId !== undefined
            ? sql`and exists (
                select 1 from entity_operation_changes c
                where c.operation_id = op.id and c.target_public_id = ${input.entityPublicId}
              )`
            : sql``
        }
      order by op.id desc
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map((row) => ({
      operation: toOperation(row),
      actorPublicId: row.actor_public_id,
      reversesOperationPublicId: row.reverses_operation_public_id,
      revertedByOperationPublicId: row.reverted_by_operation_public_id,
    }));
  }

  insertOperation(input: NewOperation): Promise<EntityOperation> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<OperationRow>`
        insert into entity_operations (
          public_id, org_id, namespace_id, operation_type, status, idempotency_key,
          actor_id, actor_type, reason, before_snapshot, after_snapshot,
          reverses_operation_id, retry_of_operation_id, revert_status, revert_summary
        ) values (
          ${publicId}, ${input.orgId}, ${input.namespaceId}, ${input.operationType},
          ${input.status ?? "completed"}, ${input.idempotencyKey},
          ${input.actorId}, ${input.actorType}, ${input.reason},
          ${input.beforeSnapshot === null ? null : JSON.stringify(input.beforeSnapshot)}::jsonb,
          ${input.afterSnapshot === null ? null : JSON.stringify(input.afterSnapshot)}::jsonb,
          ${input.reversesOperationId ?? null}, ${input.retryOfOperationId ?? null},
          ${input.revertStatus ?? "pending"},
          ${input.revertSummary === null || input.revertSummary === undefined ? null : JSON.stringify(input.revertSummary)}::jsonb
        )
        on conflict (public_id) do nothing
        returning ${OPERATION_COLUMNS}
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toOperation(row);
    });
  }

  async insertChanges(operationId: Id, changes: NewOperationChange[]): Promise<void> {
    if (changes.length === 0) return;
    const values = changes.map(
      (change) => sql`(
        ${operationId}, ${change.targetType}, ${change.targetId}, ${change.targetPublicId},
        ${change.changeAction},
        ${change.beforeState === null ? null : JSON.stringify(change.beforeState)}::jsonb,
        ${change.afterState === null ? null : JSON.stringify(change.afterState)}::jsonb,
        ${change.beforeVersion}, ${change.afterVersion},
        ${change.revertStatus ?? "pending"},
        ${change.revertResult === null || change.revertResult === undefined ? null : JSON.stringify(change.revertResult)}::jsonb
      )`,
    );
    await sql`
      insert into entity_operation_changes (
        operation_id, target_type, target_id, target_public_id, change_action,
        before_state, after_state, before_version, after_version, revert_status, revert_result
      ) values ${sql.join(values, sql`, `)}
    `.execute(this.db);
  }

  async listChanges(operationId: Id): Promise<EntityOperationChange[]> {
    const result = await sql<ChangeRow>`
      select ${CHANGE_COLUMNS} from entity_operation_changes
      where operation_id = ${operationId} order by id
    `.execute(this.db);
    return result.rows.map(toChange);
  }

  async latestReverseOperation(originalId: Id): Promise<EntityOperation | undefined> {
    const result = await sql<OperationRow>`
      select ${OPERATION_COLUMNS} from entity_operations
      where reverses_operation_id = ${originalId} order by id desc limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toOperation(row);
  }

  async projectOperation(operationId: Id, projection: OperationProjection): Promise<void> {
    const sets: RawBuilder<unknown>[] = [];
    if (projection.status !== undefined) sets.push(sql`status = ${projection.status}`);
    if (projection.revertedByOperationId !== undefined) {
      sets.push(sql`reverted_by_operation_id = ${projection.revertedByOperationId}`);
    }
    if (projection.revertStatus !== undefined) sets.push(sql`revert_status = ${projection.revertStatus}`);
    if (projection.revertSummary !== undefined) {
      sets.push(
        sql`revert_summary = ${projection.revertSummary === null ? null : JSON.stringify(projection.revertSummary)}::jsonb`,
      );
    }
    if (sets.length === 0) return;
    // Monotonic lifecycle: completed -> partially_reverted -> reverted, never back.
    const guard =
      projection.status === undefined
        ? sql`true`
        : sql`case status when 'completed' then 0 when 'partially_reverted' then 1 else 2 end
              <= case ${projection.status} when 'completed' then 0 when 'partially_reverted' then 1 else 2 end`;
    const result = await sql<{ id: string }>`
      update entity_operations set ${sql.join(sets, sql`, `)}
      where id = ${operationId} and ${guard}
      returning id
    `.execute(this.db);
    if (result.rows.length === 0) {
      throw new AppError("conflict", 409, "operation lifecycle projection rejected");
    }
  }

  async projectChange(changeId: Id, projection: ChangeProjection): Promise<void> {
    const result = await sql<{ id: string }>`
      update entity_operation_changes
      set revert_status = ${projection.revertStatus},
          revert_result = ${projection.revertResult === null ? null : JSON.stringify(projection.revertResult)}::jsonb
      where id = ${changeId} and revert_status <> 'restored'
      returning id
    `.execute(this.db);
    if (result.rows.length === 0) {
      throw new AppError("conflict", 409, "change revert projection rejected");
    }
  }

  async legacyAuditExists(publicId: string): Promise<boolean> {
    const result = await sql<{ exists: boolean }>`
      select exists (
        select 1 from entity_merges where public_id = ${publicId}
        union all
        select 1 from entity_splits where public_id = ${publicId}
      ) as exists
    `.execute(this.db);
    return result.rows[0]?.exists ?? false;
  }

  async findMergeChangeForEntity(entityId: Id): Promise<EntityOperationChange | undefined> {
    const result = await sql<ChangeRow>`
      select c.id, c.operation_id, c.target_type, c.target_id, c.target_public_id,
             c.change_action, c.before_state, c.after_state, c.before_version,
             c.after_version, c.revert_status, c.revert_result, c.created_at
      from entity_operation_changes c
      join entity_operations o on o.id = c.operation_id
      where c.target_type = 'entity' and c.target_id = ${entityId}
        and c.change_action = 'merge' and o.operation_type = 'merge'
      order by c.id desc limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toChange(row);
  }

  async lockTarget(targetType: EntityOperationTargetType, targetId: Id): Promise<boolean> {
    const result = await sql<{ id: string }>`
      select id from ${table(targetType)} where id = ${targetId} for update
    `.execute(this.db);
    return result.rows.length === 1;
  }

  async loadState(
    targetType: EntityOperationTargetType,
    targetId: Id,
  ): Promise<OperationObjectState | undefined> {
    switch (targetType) {
      case "entity": {
        const result = await sql<EntityStateRow>`
          select ${ENTITY_STATE_SELECT} ${ENTITY_STATE_FROM} where e.id = ${targetId}
        `.execute(this.db);
        const row = result.rows[0];
        return row === undefined ? undefined : entityState(row);
      }
      case "relation": {
        const result = await sql<RelationStateRow>`
          select ${RELATION_STATE_SELECT} ${RELATION_STATE_FROM} where r.id = ${targetId}
        `.execute(this.db);
        const row = result.rows[0];
        return row === undefined ? undefined : relationState(row);
      }
      case "fact": {
        const result = await sql<FactStateRow>`
          select ${FACT_STATE_SELECT} ${FACT_STATE_FROM} where f.id = ${targetId}
        `.execute(this.db);
        const row = result.rows[0];
        return row === undefined ? undefined : factState(row);
      }
      case "event": {
        const result = await sql<EventStateRow>`
          select ${EVENT_STATE_SELECT} ${EVENT_STATE_FROM} where x.id = ${targetId}
        `.execute(this.db);
        const row = result.rows[0];
        return row === undefined ? undefined : eventState(row);
      }
      case "alias": {
        const result = await sql<AliasStateRow>`
          select ${ALIAS_STATE_SELECT} ${ALIAS_STATE_FROM} where a.id = ${targetId}
        `.execute(this.db);
        const row = result.rows[0];
        return row === undefined ? undefined : aliasState(row);
      }
      case "evidence_link": {
        const result = await sql<LinkStateRow>`
          select ${LINK_STATE_SELECT} ${LINK_STATE_FROM} where l.id = ${targetId}
        `.execute(this.db);
        const row = result.rows[0];
        return row === undefined ? undefined : linkState(row);
      }
    }
  }

  async applyState(
    targetType: EntityOperationTargetType,
    targetId: Id,
    nextState: OperationObjectState,
    expectedVersion: number | null,
  ): Promise<boolean> {
    const result = await this.applyStateSql(targetType, targetId, nextState, expectedVersion);
    return result;
  }

  private async applyStateSql(
    targetType: EntityOperationTargetType,
    targetId: Id,
    s: OperationObjectState,
    expectedVersion: number | null,
  ): Promise<boolean> {
    switch (targetType) {
      case "entity": {
        const result = await sql<{ id: string }>`
          update entities set
            canonical_name = ${str(s.canonicalName)},
            normalized_name = ${str(s.normalizedName)},
            properties = ${JSON.stringify(s.properties ?? {})}::jsonb,
            visibility = ${str(s.visibility)},
            confidence = ${num(s.confidence)},
            status = ${str(s.status)},
            merged_into = ${s.mergedIntoPublicId === null || s.mergedIntoPublicId === undefined ? null : refId(s.mergedIntoPublicId, "entities")},
            version = version + 1,
            updated_at = now()
          where id = ${targetId} and version = ${expectedVersion}
          returning id
        `.execute(this.db);
        return result.rows.length === 1;
      }
      case "relation": {
        const result = await sql<{ id: string }>`
          update relations set
            subject_id = ${refId(s.subjectPublicId, "entities")},
            object_id = ${refId(s.objectPublicId, "entities")},
            properties = ${JSON.stringify(s.properties ?? {})}::jsonb,
            valid_from = ${str(s.validFrom)}::timestamptz,
            valid_to = ${nullableStr(s.validTo)}::timestamptz,
            visibility = ${str(s.visibility)},
            confidence = ${num(s.confidence)},
            status = ${str(s.status)},
            version = version + 1,
            updated_at = now()
          where id = ${targetId} and version = ${expectedVersion}
          returning id
        `.execute(this.db);
        return result.rows.length === 1;
      }
      case "fact": {
        const value = (s.value ?? { type: s.objectType, value: s.objectValue }) as {
          type: string;
          value: unknown;
        };
        const result = await sql<{ id: string }>`
          with updated as (
            update facts set
              subject_id = ${refId(s.subjectPublicId, "entities")},
              predicate = ${str(s.predicate)},
              object_type = ${str(s.objectType)},
              object_value = ${str(s.objectValue)},
              valid_from = ${str(s.validFrom)}::timestamptz,
              valid_to = ${nullableStr(s.validTo)}::timestamptz,
              visibility = ${str(s.visibility)},
              confidence = ${num(s.confidence)},
              status = ${str(s.status)},
              version = version + 1,
              updated_at = now()
            where id = ${targetId}
              ${expectedVersion === null ? sql`` : sql`and version = ${expectedVersion}`}
            returning id
          )
          update fact_values v set
            value_type = ${value.type}::varchar,
            text_value = ${value.type === "string" ? str(value.value) : null}::text,
            number_value = ${value.type === "number" ? num(value.value) : null}::numeric,
            time_value = ${value.type === "time" ? nullableStr(value.value) : null}::timestamptz,
            bool_value = ${value.type === "bool" ? value.value === true : null}::boolean
          from updated where v.fact_id = updated.id
          returning v.fact_id as id
        `.execute(this.db);
        return result.rows.length === 1;
      }
      case "event": {
        const result = await sql<{ id: string }>`
          update events set
            subject_id = ${refId(s.subjectPublicId, "entities")},
            event_type = ${str(s.eventType)},
            occurred_at = ${str(s.occurredAt)}::timestamptz,
            properties = ${JSON.stringify(s.properties ?? {})}::jsonb,
            visibility = ${str(s.visibility)},
            confidence = ${num(s.confidence)},
            status = ${str(s.status)},
            version = version + 1,
            updated_at = now()
          where id = ${targetId}
            ${expectedVersion === null ? sql`` : sql`and version = ${expectedVersion}`}
          returning id
        `.execute(this.db);
        return result.rows.length === 1;
      }
      case "alias": {
        const result = await sql<{ id: string }>`
          update entity_aliases set
            entity_id = ${refId(s.entityPublicId, "entities")},
            alias = ${str(s.alias)},
            normalized_alias = ${str(s.normalizedAlias)},
            source = ${str(s.source)}
          where id = ${targetId}
          returning id
        `.execute(this.db);
        return result.rows.length === 1;
      }
      case "evidence_link": {
        const result = await sql<{ id: string }>`
          update evidence_links set
            evidence_id = ${refId(s.evidencePublicId, "evidences")},
            target_type = ${str(s.targetType)},
            target_id = ${this.targetIdByPublicId(str(s.targetType), s.targetPublicId)},
            relation = ${str(s.relation)}
          where id = ${targetId}
          returning id
        `.execute(this.db);
        return result.rows.length === 1;
      }
    }
  }

  private targetIdByPublicId(targetType: string, publicId: unknown): RawBuilder<unknown> {
    const value = typeof publicId === "string" ? publicId : null;
    switch (targetType) {
      case "entity":
        return sql`(select id from entities where public_id = ${value})`;
      case "relation":
        return sql`(select id from relations where public_id = ${value})`;
      case "fact":
        return sql`(select id from facts where public_id = ${value})`;
      case "event":
        return sql`(select id from events where public_id = ${value})`;
      case "passage":
        return sql`(select id from passages where public_id = ${value})`;
      default:
        return sql`null`;
    }
  }

  async insertObject(
    targetType: EntityOperationTargetType,
    targetId: Id,
    s: OperationObjectState,
  ): Promise<void> {
    if (targetType === "alias") {
      const result = await sql<{ id: string }>`
        insert into entity_aliases (
          id, public_id, org_id, namespace_id, entity_id, alias, normalized_alias, source, created_at
        )
        select ${targetId}, ${str(s.publicId)}, e.org_id, e.namespace_id, e.id,
               ${str(s.alias)}, ${str(s.normalizedAlias)}, ${str(s.source)},
               coalesce(${nullableStr(s.createdAt)}::timestamptz, now())
        from entities e where e.public_id = ${str(s.entityPublicId)}
        returning id
      `.execute(this.db);
      if (result.rows.length === 0) {
        throw new AppError("conflict", 409, "alias restore target entity is missing");
      }
      return;
    }
    if (targetType === "evidence_link") {
      const result = await sql<{ id: string }>`
        insert into evidence_links (id, evidence_id, target_type, target_id, relation, created_at)
        select ${targetId}, evd.id, ${str(s.targetType)},
               ${this.targetIdByPublicId(str(s.targetType), s.targetPublicId)},
               ${str(s.relation)}, coalesce(${nullableStr(s.createdAt)}::timestamptz, now())
        from evidences evd where evd.public_id = ${str(s.evidencePublicId)}
        returning id
      `.execute(this.db);
      if (result.rows.length === 0) {
        throw new AppError("conflict", 409, "evidence link restore target is missing");
      }
      return;
    }
    throw new AppError("invalid_argument", 400, `cannot re-create ${targetType} objects`);
  }

  async deleteObject(targetType: EntityOperationTargetType, targetId: Id): Promise<void> {
    await sql`delete from ${table(targetType)} where id = ${targetId}`.execute(this.db);
  }

  async createAlias(input: {
    orgId: Id;
    namespaceId: Id;
    entityId: Id;
    alias: string;
    normalizedAlias: string;
    source: string;
  }): Promise<TargetState> {
    const inserted = await withPublicIdRetry(async (publicId) => {
      const result = await sql<{ id: string }>`
        insert into entity_aliases (
          public_id, org_id, namespace_id, entity_id, alias, normalized_alias, source
        )
        values (
          ${publicId}, ${input.orgId}, ${input.namespaceId}, ${input.entityId},
          ${input.alias}, ${input.normalizedAlias}, ${input.source}
        )
        on conflict (public_id) do nothing
        returning id
      `.execute(this.db);
      return result.rows[0]?.id;
    });
    const state = await this.loadState("alias", Number(inserted));
    if (state === undefined) {
      throw new AppError("internal_error", 500, "created alias is missing");
    }
    return { id: Number(inserted), state };
  }

  async listRelationStatesByEntity(entityId: Id): Promise<TargetState[]> {
    const result = await sql<RelationStateRow>`
      select ${RELATION_STATE_SELECT} ${RELATION_STATE_FROM}
      where (r.subject_id = ${entityId} or r.object_id = ${entityId})
        and r.status not in ('deprecated', 'rejected')
      order by r.id
    `.execute(this.db);
    return result.rows.map((row) => ({ id: Number(row.id), state: relationState(row) }));
  }

  async listFactStatesByEntity(entityId: Id): Promise<TargetState[]> {
    const result = await sql<FactStateRow>`
      select ${FACT_STATE_SELECT} ${FACT_STATE_FROM}
      where f.subject_id = ${entityId} and f.status not in ('deprecated', 'rejected')
      order by f.id
    `.execute(this.db);
    return result.rows.map((row) => ({ id: Number(row.id), state: factState(row) }));
  }

  async listEventStatesByEntity(entityId: Id): Promise<TargetState[]> {
    const result = await sql<EventStateRow>`
      select ${EVENT_STATE_SELECT} ${EVENT_STATE_FROM}
      where x.subject_id = ${entityId} and x.status not in ('deprecated', 'rejected')
      order by x.id
    `.execute(this.db);
    return result.rows.map((row) => ({ id: Number(row.id), state: eventState(row) }));
  }

  async listAliasStatesByEntity(entityId: Id): Promise<TargetState[]> {
    const result = await sql<AliasStateRow>`
      select ${ALIAS_STATE_SELECT} ${ALIAS_STATE_FROM}
      where a.entity_id = ${entityId} order by a.id
    `.execute(this.db);
    return result.rows.map((row) => ({ id: Number(row.id), state: aliasState(row) }));
  }

  async listEvidenceLinkStates(
    targetType: "entity" | "relation" | "fact" | "event",
    targetId: Id,
  ): Promise<TargetState[]> {
    const result = await sql<LinkStateRow>`
      select ${LINK_STATE_SELECT} ${LINK_STATE_FROM}
      where l.target_type = ${targetType} and l.target_id = ${targetId}
      order by l.id
    `.execute(this.db);
    return result.rows.map((row) => ({ id: Number(row.id), state: linkState(row) }));
  }

  async findAliasStateByNormalized(
    namespaceId: Id,
    normalizedAlias: string,
  ): Promise<TargetState | undefined> {
    const result = await sql<AliasStateRow>`
      select ${ALIAS_STATE_SELECT} ${ALIAS_STATE_FROM}
      where a.namespace_id = ${namespaceId} and a.normalized_alias = ${normalizedAlias}
      limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : { id: Number(row.id), state: aliasState(row) };
  }

  async savepoint(name: string): Promise<void> {
    await sql`savepoint ${sql.id(name)}`.execute(this.db);
  }

  async rollbackToSavepoint(name: string): Promise<void> {
    await sql`rollback to savepoint ${sql.id(name)}`.execute(this.db);
  }

  async releaseSavepoint(name: string): Promise<void> {
    await sql`release savepoint ${sql.id(name)}`.execute(this.db);
  }
}

export class PostgresEntityOperationTransactions implements EntityOperationTransactions {
  constructor(
    private readonly db: Db,
    private readonly outbox: OutboxWriter,
  ) {}

  run<T>(fn: (scope: EntityOperationScope) => Promise<T>, options?: EntityOperationRunOptions): Promise<T> {
    const lockTimeoutMs = options?.lockTimeoutMs ?? 5_000;
    const statementTimeoutMs = options?.statementTimeoutMs ?? 30_000;
    return this.db.transaction().execute(async (trx) => {
      // set_config(..., true) is SET LOCAL and accepts bind parameters.
      await sql`select set_config('lock_timeout', ${String(lockTimeoutMs)}, true)`.execute(trx);
      await sql`select set_config('statement_timeout', ${String(statementTimeoutMs)}, true)`.execute(trx);
      return fn({
        operations: new PostgresEntityOperationRepository(trx, this.outbox),
        entities: new PostgresEntityRepository(trx),
        resolutions: new PostgresResolutionRepository(trx),
      });
    });
  }
}
