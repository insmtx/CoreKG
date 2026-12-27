import { sql, type Transaction } from "kysely";
import { AppError, type Database, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  AppendRevisionInput,
  EntityRevisionStorePort,
} from "../application/entity-revision-store.js";
import type { FactValue } from "../domain/fact.js";
import { formatFactValue } from "../domain/fact.js";
import type { RevisionRecord, RevisionTargetType } from "../domain/revisions.js";
import { validateEffectiveInterval } from "../domain/revisions.js";

interface RevisionRow {
  id: string;
  org_id: string;
  namespace_id: string;
  target_id: string;
  version: number;
  effective_ontology_version_id: string | null;
  effective_from: Date;
  effective_to: Date | null;
  value: unknown;
  recorded_at: Date;
  superseded_at: Date | null;
  change_kind: string;
  changed_by: string | null;
  reason: string;
  idempotency_key: string | null;
}

const SELECT = (kind: RevisionTargetType) =>
  kind === "fact"
    ? sql`
        r.id, r.org_id, r.namespace_id, r.fact_id as target_id, r.version,
        r.effective_ontology_version_id, r.valid_from as effective_from,
        r.valid_to as effective_to, r.value, r.recorded_at, r.superseded_at,
        r.change_kind, r.changed_by, r.reason, r.idempotency_key
      `
    : sql`
        r.id, r.org_id, r.namespace_id, r.event_id as target_id, r.version,
        r.effective_ontology_version_id, r.occurred_at as effective_from,
        null::timestamptz as effective_to, r.properties as value,
        r.recorded_at, r.superseded_at, r.change_kind, r.changed_by, r.reason,
        r.idempotency_key
      `;

function toRecord(row: RevisionRow, kind: RevisionTargetType): RevisionRecord {
  return {
    id: Number(row.id),
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    targetType: kind,
    targetId: Number(row.target_id),
    version: row.version,
    effectiveFrom: row.effective_from.toISOString(),
    effectiveTo: row.effective_to === null ? null : row.effective_to.toISOString(),
    value: row.value,
    changeKind: row.change_kind as RevisionRecord["changeKind"],
    actorId: row.changed_by === null ? null : Number(row.changed_by),
    eovId:
      row.effective_ontology_version_id === null
        ? null
        : Number(row.effective_ontology_version_id),
    reason: row.reason,
    recordedAt: row.recorded_at.toISOString(),
    supersededAt: row.superseded_at === null ? null : row.superseded_at.toISOString(),
    ...(row.idempotency_key === null ? {} : { idempotencyKey: row.idempotency_key }),
  };
}

function asFactValue(value: unknown): FactValue {
  if (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    (value.type === "string" || value.type === "number" || value.type === "time" || value.type === "bool")
  ) {
    return value as FactValue;
  }
  // Bare scalars are normalized so the jsonb column always holds a typed value.
  if (typeof value === "string") return { type: "string", value };
  if (typeof value === "number") return { type: "number", value };
  if (typeof value === "boolean") return { type: "bool", value };
  throw new AppError("invalid_argument", 400, "fact revision value must be a typed fact value");
}

/**
 * PG adapter over fact_revisions / event_revisions (design §6.3). Appends run
 * inside the caller's business transaction; the parent row lock held by the
 * service serializes version assignment. The GiST EXCLUDE constraint is the
 * last line of defense against overlapping recorded intervals.
 */
export class PostgresEntityRevisionStore implements EntityRevisionStorePort {
  constructor(private readonly db: Db) {}

  async appendRevision(
    trx: Transaction<Database>,
    input: AppendRevisionInput,
  ): Promise<RevisionRecord> {
    validateEffectiveInterval(input.effectiveFrom, input.effectiveTo ?? null);
    const kind = input.targetType;
    const table = sql.table(kind === "fact" ? "fact_revisions" : "event_revisions");
    const idColumn = sql.ref(kind === "fact" ? "fact_id" : "event_id");

    if (input.idempotencyKey !== undefined) {
      const prior = await sql<RevisionRow>`
        select ${SELECT(kind)} from ${table} r
        where r.org_id = ${input.orgId} and ${idColumn} = ${input.targetId}
          and r.idempotency_key = ${input.idempotencyKey}
      `.execute(trx);
      const row = prior.rows[0];
      if (row !== undefined) return toRecord(row, kind);
    }

    const recordedAt =
      input.recordedAt === undefined
        ? (await sql<{ now: Date }>`select now() as now`.execute(trx)).rows[0]!.now
        : new Date(input.recordedAt);

    const next = await sql<{ version: number }>`
      select coalesce(max(version), 0) + 1 as version from ${table}
      where ${idColumn} = ${input.targetId}
    `.execute(trx);
    const version = next.rows[0]!.version;

    // Same-instant supersede leaves the prior revision an empty [T, T) range.
    await sql`
      update ${table} set superseded_at = ${recordedAt}
      where ${idColumn} = ${input.targetId} and superseded_at is null
    `.execute(trx);

    if (kind === "fact") {
      const parent = await sql<{
        subject_id: string;
        predicate: string;
        property_key: string | null;
        property_id: string | null;
      }>`
        select subject_id, predicate, property_key, property_id from facts
        where id = ${input.targetId} and org_id = ${input.orgId}
      `.execute(trx);
      const fact = parent.rows[0];
      if (fact === undefined) throw new AppError("not_found", 404, "fact not found");
      const value = asFactValue(input.value);
      const inserted = await sql<RevisionRow>`
        with inserted as (
          insert into fact_revisions (
            fact_id, version, org_id, namespace_id, subject_id, predicate,
            effective_ontology_version_id, property_key, property_id,
            object_type, object_value, value, valid_from, valid_to,
            recorded_at, change_kind, changed_by, reason, idempotency_key
          ) values (
            ${input.targetId}, ${version}, ${input.orgId}, ${input.namespaceId},
            ${fact.subject_id}, ${fact.predicate}, ${input.eovId},
            ${fact.property_key}, ${fact.property_id},
            ${value.type}::varchar, ${formatFactValue(value)}::text,
            ${JSON.stringify(value)}::jsonb, ${new Date(input.effectiveFrom)},
            ${input.effectiveTo == null ? null : new Date(input.effectiveTo)},
            ${recordedAt}, ${input.changeKind}, ${input.actorId},
            ${input.reason ?? ""}, ${input.idempotencyKey ?? null}
          )
          returning *
        )
        select ${SELECT(kind)} from inserted r
      `.execute(trx);
      return toRecord(inserted.rows[0]!, kind);
    }

    const parent = await sql<{ subject_id: string; event_type: string }>`
      select subject_id, event_type from events
      where id = ${input.targetId} and org_id = ${input.orgId}
    `.execute(trx);
    const event = parent.rows[0];
    if (event === undefined) throw new AppError("not_found", 404, "event not found");
    const inserted = await sql<RevisionRow>`
      with inserted as (
        insert into event_revisions (
          event_id, version, org_id, namespace_id, event_type, subject_id,
          effective_ontology_version_id, occurred_at, properties,
          recorded_at, change_kind, changed_by, reason, idempotency_key
        ) values (
          ${input.targetId}, ${version}, ${input.orgId}, ${input.namespaceId},
          ${event.event_type}, ${event.subject_id}, ${input.eovId},
          ${new Date(input.effectiveFrom)}, ${JSON.stringify(input.value ?? {})}::jsonb,
          ${recordedAt}, ${input.changeKind}, ${input.actorId},
          ${input.reason ?? ""}, ${input.idempotencyKey ?? null}
        )
        returning *
      )
      select ${SELECT(kind)} from inserted r
    `.execute(trx);
    return toRecord(inserted.rows[0]!, kind);
  }

  current(input: {
    orgId: Id;
    targetId: Id;
    kind: RevisionTargetType;
    at: string;
  }): Promise<RevisionRecord[]> {
    return this.asOf({
      orgId: input.orgId,
      targetId: input.targetId,
      kind: input.kind,
      asOf: input.at,
    });
  }

  async asOf(input: {
    orgId: Id;
    targetId: Id;
    kind: RevisionTargetType;
    asOf?: string;
    recordedAsOf?: string;
  }): Promise<RevisionRecord[]> {
    const kind = input.kind;
    const table = sql.table(kind === "fact" ? "fact_revisions" : "event_revisions");
    const idColumn = sql.ref(kind === "fact" ? "fact_id" : "event_id");
    const recorded =
      input.recordedAsOf === undefined
        ? sql`and r.superseded_at is null`
        : sql`and r.recorded_at <= ${new Date(input.recordedAsOf)}
              and (r.superseded_at is null or r.superseded_at > ${new Date(input.recordedAsOf)})`;
    const effective =
      input.asOf === undefined
        ? sql``
        : kind === "fact"
          ? sql`and r.valid_from <= ${new Date(input.asOf)}
                and (r.valid_to is null or r.valid_to > ${new Date(input.asOf)})`
          : sql`and r.occurred_at <= ${new Date(input.asOf)}`;
    const result = await sql<RevisionRow>`
      select ${SELECT(kind)} from ${table} r
      where r.org_id = ${input.orgId} and ${idColumn} = ${input.targetId}
        ${recorded} ${effective}
      order by r.version
    `.execute(this.db);
    return result.rows.map((row) => toRecord(row, kind));
  }
}
