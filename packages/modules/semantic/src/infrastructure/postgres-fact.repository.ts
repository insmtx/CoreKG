import { sql, type RawBuilder } from "kysely";
import { withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  FactConflict,
  FactRepository,
  FactRevisionQuery,
  FactRevisionView,
  FactUpdateInput,
  KnowledgeStatusInput,
  NewFact,
  ReadAcl,
  ReadScope,
} from "../application/ports.js";
import type { Fact, FactValue } from "../domain/fact.js";
import type { RevisionChangeKind } from "../domain/revisions.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";

interface FactRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  subject_id: string;
  subject_public_id: string;
  predicate: string;
  effective_ontology_version_id: string | null;
  property_key: string | null;
  property_id: string | null;
  object_type: string;
  object_value: string;
  valid_from: Date;
  valid_to: Date | null;
  recorded_at: Date;
  visibility: string;
  status: string;
  version: number;
  confidence: string | null;
  value_type: string;
  text_value: string | null;
  number_value: string | null;
  time_value: Date | null;
  bool_value: boolean | null;
}

const SELECT = sql`
  f.id, f.public_id, f.org_id, f.namespace_id as namespace_id,
  f.subject_id,
  e.public_id as subject_public_id,
  f.predicate, f.effective_ontology_version_id, f.property_key, f.property_id,
  f.object_type, f.object_value, f.valid_from, f.valid_to,
  f.recorded_at, f.visibility, f.status, f.version, f.confidence,
  v.value_type, v.text_value, v.number_value, v.time_value, v.bool_value
`;

const FROM = sql`
  from facts f
  join fact_values v on v.fact_id = f.id
  join entities e on e.id = f.subject_id
`;

function toValue(row: FactRow): FactValue {
  switch (row.value_type) {
    case "string":
      return { type: "string", value: row.text_value ?? "" };
    case "number":
      return { type: "number", value: Number(row.number_value ?? 0) };
    case "time":
      return { type: "time", value: row.time_value ?? new Date(0) };
    case "bool":
      return { type: "bool", value: row.bool_value === true };
    default:
      throw new Error(`unknown fact value type: ${row.value_type}`);
  }
}

function toFact(row: FactRow): Fact {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    subjectId: Number(row.subject_id),
    subjectPublicId: row.subject_public_id,
    predicate: row.predicate,
    effectiveOntologyVersionId:
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id),
    propertyKey: row.property_key,
    propertyId: row.property_id === null ? null : Number(row.property_id),
    value: toValue(row),
    validFrom: row.valid_from,
    validTo: row.valid_to,
    recordedAt: row.recorded_at,
    visibility: row.visibility as Visibility,
    status: row.status as KnowledgeStatus,
    version: row.version,
    confidence: row.confidence === null ? null : Number(row.confidence),
  };
}

function columns(value: FactValue): {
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

interface RevisionRow {
  id: string;
  fact_id: string;
  fact_public_id: string;
  org_id: string;
  namespace_id: string;
  subject_id: string;
  subject_public_id: string;
  predicate: string;
  effective_ontology_version_id: string | null;
  property_key: string | null;
  property_id: string | null;
  value: unknown;
  valid_from: Date;
  valid_to: Date | null;
  visibility: string;
  status: string;
  confidence: string | null;
  version: number;
  change_kind: string;
  actor_public_id: string | null;
  reason: string;
  recorded_at: Date;
  superseded_at: Date | null;
}

/** jsonb round-trips time values as ISO strings; restore the Date the domain expects. */
function revisionValue(raw: unknown): FactValue {
  const value = raw as { type: FactValue["type"]; value: unknown };
  if (value.type === "time") {
    return { type: "time", value: new Date(value.value as string | Date) };
  }
  return raw as FactValue;
}

function toRevisionView(row: RevisionRow): FactRevisionView {
  return {
    factId: Number(row.fact_id),
    factPublicId: row.fact_public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    subjectId: Number(row.subject_id),
    subjectPublicId: row.subject_public_id,
    predicate: row.predicate,
    effectiveOntologyVersionId:
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id),
    propertyKey: row.property_key,
    propertyId: row.property_id === null ? null : Number(row.property_id),
    value: revisionValue(row.value),
    validFrom: row.valid_from,
    validTo: row.valid_to,
    visibility: row.visibility as Visibility,
    status: row.status as KnowledgeStatus,
    confidence: row.confidence === null ? null : Number(row.confidence),
    version: row.version,
    changeKind: row.change_kind as RevisionChangeKind,
    actorPublicId: row.actor_public_id,
    reason: row.reason,
    recordedAt: row.recorded_at,
    supersededAt: row.superseded_at,
  };
}

export class PostgresFactRepository implements FactRepository {
  constructor(private readonly db: Db) {}

  insert(input: NewFact): Promise<Fact> {
    const typed = columns(input.value);
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<FactRow>`
        with inserted as (
          insert into facts (
            public_id, org_id, namespace_id, subject_id, predicate,
            effective_ontology_version_id, property_key, property_id, object_type,
            object_value, valid_from, valid_to, recorded_at, visibility,
            confidence, created_by, status
          )
          values (
            ${publicId}, ${input.orgId}, ${input.namespaceId}, ${input.subjectId},
            ${input.predicate}, ${input.effectiveOntologyVersionId}, ${input.propertyKey},
            ${input.propertyId}, ${input.value.type}::varchar, ${input.objectValue}::text,
            ${input.validFrom}, ${input.validTo}, ${input.recordedAt},
            ${input.visibility}, ${input.confidence}, ${input.createdBy}, ${input.status}
          )
          on conflict (public_id) do nothing
          returning *
        ), stored_value as (
          insert into fact_values (fact_id, value_type, text_value, number_value, time_value, bool_value)
          select inserted.id, ${input.value.type}::varchar, ${typed.text}::text,
                 ${typed.number}::numeric, ${typed.time}::timestamptz, ${typed.bool}::boolean
          from inserted
          returning fact_id, value_type, text_value, number_value, time_value, bool_value
        )
        select ${SELECT}
        from inserted f
        join stored_value v on v.fact_id = f.id
        join entities e on e.id = f.subject_id
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toFact(row);
    });
  }

  async findByPublicId(orgId: Id, publicId: string, read?: ReadScope): Promise<Fact | undefined> {
    const result = await sql<FactRow>`
      select ${SELECT} ${FROM}
      where f.org_id = ${orgId} and f.public_id = ${publicId}
      ${
        read === undefined
          ? sql``
          : sql`and f.namespace_id = ${read.namespaceId}
                and ${read.readFilter.readableSql("fact", read.caller, "f")}
                and ${read.readFilter.readableSql("entity", read.caller, "e")}`
      }
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toFact(row);
  }

  async lockByPublicId(orgId: Id, publicId: string): Promise<Fact | undefined> {
    const result = await sql<FactRow>`
      select ${SELECT} ${FROM}
      where f.org_id = ${orgId} and f.public_id = ${publicId}
      for update of f
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toFact(row);
  }

  async update(input: FactUpdateInput): Promise<Fact | undefined> {
    const typed = columns(input.value);
    await sql`
      update facts set
        object_type = ${input.value.type}::varchar,
        object_value = ${input.objectValue}::text,
        effective_ontology_version_id = ${input.effectiveOntologyVersionId},
        property_key = ${input.propertyKey},
        property_id = ${input.propertyId},
        valid_from = ${input.validFrom},
        valid_to = ${input.validTo},
        visibility = ${input.visibility},
        confidence = ${input.confidence},
        recorded_at = ${input.recordedAt},
        updated_by = ${input.updatedBy},
        version = version + 1,
        updated_at = now()
      where id = ${input.id}
    `.execute(this.db);
    await sql`
      update fact_values set
        value_type = ${input.value.type}::varchar,
        text_value = ${typed.text}::text,
        number_value = ${typed.number}::numeric,
        time_value = ${typed.time}::timestamptz,
        bool_value = ${typed.bool}::boolean
      where fact_id = ${input.id}
    `.execute(this.db);
    return this.findById(input.id);
  }

  async setStatus(input: KnowledgeStatusInput): Promise<Fact | undefined> {
    await sql`
      update facts set
        status = ${input.status},
        recorded_at = ${input.recordedAt},
        updated_by = ${input.updatedBy},
        version = version + 1,
        updated_at = now()
      where id = ${input.id}
    `.execute(this.db);
    return this.findById(input.id);
  }

  private async findById(id: Id): Promise<Fact | undefined> {
    const result = await sql<FactRow>`
      select ${SELECT} ${FROM} where f.id = ${id}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toFact(row);
  }

  async list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    predicate: string | undefined;
    asOf: Date | undefined;
    includeDeprecated: boolean;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<{ items: Fact[]; nextCursor: string | null }> {
    const cursorId = input.cursor === undefined ? undefined : Number(input.cursor);
    const result = await sql<FactRow>`
      select ${SELECT} ${FROM}
      where f.org_id = ${input.orgId}
        and f.namespace_id = ${input.namespaceId}
        and f.status ${input.includeDeprecated ? sql`in ('published', 'deprecated', 'conflicted')` : sql`= 'published'`}
        and ${input.readFilter.readableSql("fact", input.caller, "f")}
        and ${input.readFilter.readableSql("entity", input.caller, "e")}
        ${input.subjectId === undefined ? sql`` : sql`and f.subject_id = ${input.subjectId}`}
        ${input.predicate === undefined ? sql`` : sql`and f.predicate = ${input.predicate}`}
        ${
          input.asOf === undefined
            ? sql``
            : sql`and f.valid_from <= ${input.asOf} and (f.valid_to is null or f.valid_to > ${input.asOf})`
        }
        ${cursorId === undefined ? sql`` : sql`and f.id < ${cursorId}`}
      order by f.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    const rows = result.rows.slice(0, input.limit).map(toFact);
    const nextCursor =
      result.rows.length > input.limit && rows.length > 0
        ? String(rows[rows.length - 1]!.id)
        : null;
    return { items: rows, nextCursor };
  }

  async listConflicts(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    limit: number;
  } & ReadAcl): Promise<FactConflict[]> {
    // Both sides of a pair must be readable; only e/r/f aliases are allowed,
    // so each fact is checked through an EXISTS subquery aliased `f`.
    const factReadable = (idRef: RawBuilder<unknown>) => sql`
      exists (
        select 1 from facts f
        where f.id = ${idRef}
          and f.status = 'published'
          and ${input.readFilter.readableSql("fact", input.caller, "f")}
      )
    `;
    const pairs = await sql<{
      first_id: string;
      second_id: string;
      overlap_from: Date;
      overlap_to: Date | null;
    }>`
      select f1.id as first_id, f2.id as second_id,
             greatest(f1.valid_from, f2.valid_from) as overlap_from,
             case
               when f1.valid_to is null then f2.valid_to
               when f2.valid_to is null then f1.valid_to
               else least(f1.valid_to, f2.valid_to)
             end as overlap_to
      from facts f1
      join facts f2
        on f2.org_id = f1.org_id
       and f2.namespace_id = f1.namespace_id
       and f2.subject_id = f1.subject_id
       and f2.predicate = f1.predicate
       and f2.id > f1.id
       and f2.status = 'published'
      where f1.org_id = ${input.orgId}
        and f1.namespace_id = ${input.namespaceId}
        and f1.status = 'published'
        and ${factReadable(sql`f1.id`)}
        and ${factReadable(sql`f2.id`)}
        and exists (
          select 1 from entities e
          where e.id = f1.subject_id
            and ${input.readFilter.readableSql("entity", input.caller, "e")}
        )
        ${input.subjectId === undefined ? sql`` : sql`and f1.subject_id = ${input.subjectId}`}
        and f1.valid_from < coalesce(f2.valid_to, 'infinity'::timestamptz)
        and f2.valid_from < coalesce(f1.valid_to, 'infinity'::timestamptz)
        and (
          f1.object_type <> f2.object_type
          or f1.object_value <> f2.object_value
        )
      order by f1.id, f2.id
      limit ${input.limit}
    `.execute(this.db);
    if (pairs.rows.length === 0) {
      return [];
    }
    const ids = new Set<number>();
    for (const pair of pairs.rows) {
      ids.add(Number(pair.first_id));
      ids.add(Number(pair.second_id));
    }
    const facts = await sql<FactRow>`
      select ${SELECT} ${FROM}
      where f.org_id = ${input.orgId}
        and f.namespace_id = ${input.namespaceId}
        and f.status = 'published'
        and ${input.readFilter.readableSql("fact", input.caller, "f")}
        and ${input.readFilter.readableSql("entity", input.caller, "e")}
        and f.id = any(${[...ids]}::bigint[])
    `.execute(this.db);
    const byId = new Map(facts.rows.map((row) => {
      const fact = toFact(row);
      return [fact.id, fact] as const;
    }));
    const conflicts: FactConflict[] = [];
    for (const pair of pairs.rows) {
      const existing = byId.get(Number(pair.first_id));
      const conflicting = byId.get(Number(pair.second_id));
      if (existing !== undefined && conflicting !== undefined) {
        conflicts.push({
          existing,
          conflicting,
          overlapFrom: pair.overlap_from,
          overlapTo: pair.overlap_to,
        });
      }
    }
    return conflicts;
  }

  async listBySubject(input: { namespaceId: Id; subjectId: Id }): Promise<Fact[]> {
    const result = await sql<FactRow>`
      select ${SELECT} ${FROM}
      where f.namespace_id = ${input.namespaceId}
        and f.subject_id = ${input.subjectId}
        and f.status = 'published'
      order by f.public_id
    `.execute(this.db);
    return result.rows.map(toFact);
  }

  async findOverlapConflict(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id;
    predicate: string;
    validFrom: Date;
    validTo: Date | null;
    objectType: string;
    objectValue: string;
    excludeId: Id;
  }): Promise<Fact | undefined> {
    const result = await sql<FactRow>`
      select ${SELECT} ${FROM}
      where f.org_id = ${input.orgId}
        and f.namespace_id = ${input.namespaceId}
        and f.subject_id = ${input.subjectId}
        and f.predicate = ${input.predicate}
        and f.status = 'published'
        and f.id <> ${input.excludeId}
        and f.valid_from < coalesce(${input.validTo}::timestamptz, 'infinity'::timestamptz)
        and (f.valid_to is null or f.valid_to > ${input.validFrom})
        and (f.object_type <> ${input.objectType} or f.object_value <> ${input.objectValue})
      order by f.id
      limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toFact(row);
  }

  async listRevisions(
    input: FactRevisionQuery & ReadAcl,
  ): Promise<{ items: FactRevisionView[]; nextCursor: string | null }> {
    const cursorId = input.cursor === undefined ? undefined : Number(input.cursor);
    // history=true without recorded_as_of returns every revision; otherwise
    // only the cognition current at the query time (or now) is returned.
    const recorded =
      input.recordedAsOf !== undefined
        ? sql`and r.recorded_at <= ${input.recordedAsOf}
              and (r.superseded_at is null or r.superseded_at > ${input.recordedAsOf})`
        : input.history
          ? sql``
          : sql`and r.superseded_at is null`;
    // At a past cognition the status is the one the revision itself carried
    // (derived from change_kind), not today's row status; visibility,
    // confidence and ACL stay on the current parent. Publication is
    // monotonic: a parent that never reached a formal status was never
    // published, so its revisions report the parent's draft status and the
    // collection gate excludes them. Without recorded_as_of the view reports
    // the current status of the parent row.
    // shortcut: a draft later published reports 'published' even at cognitions
    // before its publication; exact publish-time tracking needs a formal-status
    // revision marker, upgrade when publish records carry status transitions.
    const status =
      input.recordedAsOf === undefined
        ? sql`f.status`
        : sql`case when f.status in ('published', 'deprecated', 'conflicted')
                then case r.change_kind
                  when 'deprecate' then 'deprecated'
                  when 'conflict_mark' then 'conflicted'
                  else 'published'
                end
                else f.status
              end`;
    const result = await sql<RevisionRow>`
      select r.id, r.fact_id, f.public_id as fact_public_id,
             r.org_id, r.namespace_id, r.subject_id, e.public_id as subject_public_id,
             r.predicate, r.effective_ontology_version_id, r.property_key, r.property_id,
             r.value, r.valid_from, r.valid_to,
             f.visibility, ${status} as status, f.confidence,
             r.version, r.change_kind, u.public_id as actor_public_id, r.reason,
             r.recorded_at, r.superseded_at
      from fact_revisions r
      join facts f on f.id = r.fact_id
      join entities e on e.id = r.subject_id
      left join users u on u.id = r.changed_by
      where r.org_id = ${input.orgId}
        and r.namespace_id = ${input.namespaceId}
        and ${input.readFilter.readableSql("fact", input.caller, "f")}
        and ${input.readFilter.readableSql("entity", input.caller, "e")}
        ${
          input.factId === undefined
            ? sql`and ${status} ${input.includeDeprecated ? sql`in ('published', 'deprecated', 'conflicted')` : sql`= 'published'`}`
            : sql``
        }
        ${input.factId === undefined ? sql`` : sql`and r.fact_id = ${input.factId}`}
        ${input.subjectId === undefined ? sql`` : sql`and r.subject_id = ${input.subjectId}`}
        ${input.predicate === undefined ? sql`` : sql`and r.predicate = ${input.predicate}`}
        ${
          input.asOf === undefined
            ? sql``
            : sql`and r.valid_from <= ${input.asOf} and (r.valid_to is null or r.valid_to > ${input.asOf})`
        }
        ${recorded}
        ${cursorId === undefined ? sql`` : sql`and r.id < ${cursorId}`}
      order by r.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    const rows = result.rows.slice(0, input.limit).map(toRevisionView);
    const nextCursor =
      result.rows.length > input.limit && rows.length > 0
        ? String(result.rows[input.limit - 1]!.id)
        : null;
    return { items: rows, nextCursor };
  }

  async delete(id: Id): Promise<boolean> {
    await sql`delete from fact_revisions where fact_id = ${id}`.execute(this.db);
    await sql`delete from fact_values where fact_id = ${id}`.execute(this.db);
    const result = await sql<{ id: string }>`
      delete from facts where id = ${id} returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }
}
