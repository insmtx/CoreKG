import { sql } from "kysely";
import { AppError, createId, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { normalizeEntityName } from "../domain/entity.js";
import { formatFactValue, type FactValue } from "../domain/fact.js";

interface PublishCandidateBase {
  orgId: Id;
  createdBy: Id;
  targetType: string;
  payload: Record<string, unknown>;
  confidence: number | null;
  evidenceIds?: Id[];
}

export type PublishCandidateInput = PublishCandidateBase &
  (
    | { namespaceId: Id; spaceId?: Id }
    | { namespaceId?: Id; spaceId: Id }
  );

type NormalizedPublishInput = PublishCandidateBase & { namespaceId: Id };

type DeprecateInput = {
  orgId: Id;
  targetType: string;
  targetPublicId: string;
} & (
  | { namespaceId: Id; spaceId?: Id }
  | { namespaceId?: Id; spaceId: Id }
);

function requireNamespaceId(input: { namespaceId?: Id; spaceId?: Id }): Id {
  const namespaceId = input.namespaceId ?? input.spaceId;
  if (namespaceId === undefined) {
    throw new AppError("invalid_argument", 400, "namespace_id_required");
  }
  return namespaceId;
}

export type PublishTarget = "entity" | "relation" | "fact" | "event";

export type PublishOutcome =
  | { status: "published"; targetType: PublishTarget; targetId: Id; publicId: string }
  | { status: "conflict"; existingPublicId: string }
  | { status: "unsupported"; reason: string };

/**
 * Authoritative publish path for candidates: writes knowledge objects as
 * `published`, binds evidence links and detects conflicting live relations /
 * facts. Curation calls this through a port so it never touches semantic
 * tables itself.
 */
export function createGraphPublicationWriter(db: Db): {
  publish(input: PublishCandidateInput): Promise<PublishOutcome>;
  deprecate(
    input: DeprecateInput,
  ): Promise<{ targetId: Id; targetPublicId: string } | undefined>;
} {
  return {
    async publish(input) {
      const normalized: NormalizedPublishInput = {
        ...input,
        namespaceId: requireNamespaceId(input),
      };
      const outcome = await publishByType(db, normalized);
      if (outcome.status === "published" && (input.evidenceIds ?? []).length > 0) {
        await bindEvidence(db, normalized, outcome.targetType, outcome.targetId);
      }
      return outcome;
    },
    async deprecate(input) {
      const table = targetTable(input.targetType);
      if (table === null) return undefined;
      const namespaceId = requireNamespaceId(input);
      const updated = await sql<{ id: string; public_id: string }>`
        update ${sql.table(table)} set status = 'deprecated', updated_at = now()
        where public_id = ${input.targetPublicId}
          and org_id = ${input.orgId}
          and coalesce(namespace_id, space_id) = ${namespaceId}
        returning id, public_id
      `.execute(db);
      const row = updated.rows[0];
      return row === undefined
        ? undefined
        : { targetId: Number(row.id), targetPublicId: row.public_id };
    },
  };
}

function publishByType(db: Db, input: NormalizedPublishInput): Promise<PublishOutcome> {
  if (input.targetType === "entity") return publishEntity(db, input);
  if (input.targetType === "relation") return publishRelation(db, input);
  if (input.targetType === "fact") return publishFact(db, input);
  if (input.targetType === "event") return publishEvent(db, input);
  return Promise.resolve({ status: "unsupported", reason: "target_type_unsupported" });
}

function targetTable(targetType: string): string | null {
  if (targetType === "entity") return "entities";
  if (targetType === "relation") return "relations";
  if (targetType === "fact") return "facts";
  if (targetType === "event") return "events";
  return null;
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
      and coalesce(e.namespace_id, e.space_id) = ${input.namespaceId}
      and e.id = any(${input.evidenceIds ?? []}::bigint[])
    on conflict (evidence_id, target_type, target_id, relation) do nothing
  `.execute(db);
}

async function publishEntity(db: Db, input: NormalizedPublishInput): Promise<PublishOutcome> {
  const classId = Number(input.payload.class_id);
  const name = String(input.payload.name ?? "").trim();
  if (!Number.isInteger(classId) || name === "") {
    return { status: "unsupported", reason: "entity_payload_invalid" };
  }
  const properties = (input.payload.properties as Record<string, unknown> | undefined) ?? {};
  const normalized = normalizeEntityName(name);

  const existing = await findEntity(db, input.namespaceId, classId, normalized);
  if (existing !== undefined) {
    if (existing.status !== "published") {
      await sql`
        update entities set status = 'published', updated_at = now()
        where id = ${existing.id}
      `.execute(db);
    }
    return { status: "published", targetType: "entity", targetId: existing.id, publicId: existing.publicId };
  }

  const inserted = await sql<{ id: string; public_id: string }>`
    insert into entities (
      public_id, org_id, space_id, namespace_id, class_id, canonical_name, normalized_name,
      properties, visibility, confidence, created_by, status
    ) values (
      ${createId()}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId}, ${classId},
      ${name}, ${normalized}, ${JSON.stringify(properties)}::jsonb, 'space',
      ${input.confidence}, ${input.createdBy}, 'published'
    )
    on conflict (space_id, class_id, normalized_name) where merged_into is null do nothing
    returning id, public_id
  `.execute(db);
  const insertedRow = inserted.rows[0];
  if (insertedRow !== undefined) {
    return {
      status: "published",
      targetType: "entity",
      targetId: Number(insertedRow.id),
      publicId: insertedRow.public_id,
    };
  }
  const raced = await findEntity(db, input.namespaceId, classId, normalized);
  if (raced === undefined) {
    return { status: "unsupported", reason: "entity_insert_conflict" };
  }
  return { status: "published", targetType: "entity", targetId: raced.id, publicId: raced.publicId };
}

async function publishRelation(db: Db, input: NormalizedPublishInput): Promise<PublishOutcome> {
  const typeId = Number(input.payload.type_id);
  const subjectName = String(input.payload.subject_name ?? "").trim();
  const objectName = String(input.payload.object_name ?? "").trim();
  if (!Number.isInteger(typeId) || subjectName === "" || objectName === "") {
    return { status: "unsupported", reason: "relation_payload_invalid" };
  }
  const subjectTag = toIdOrNull(input.payload.subject_tag_id);
  const objectTag = toIdOrNull(input.payload.object_tag_id);
  const subject = await resolveEntity(db, input, subjectName, subjectTag);
  const object = await resolveEntity(db, input, objectName, objectTag);
  if (subject === undefined || object === undefined) {
    return { status: "unsupported", reason: "relation_endpoint_unresolved" };
  }
  if (subject.id === object.id) {
    return { status: "unsupported", reason: "relation_self_loop" };
  }

  const conflicting = await sql<{ public_id: string }>`
    select public_id from relations
    where coalesce(namespace_id, space_id) = ${input.namespaceId}
      and subject_id = ${subject.id}
      and object_id = ${object.id}
      and relation_type_id = ${typeId}
      and status = 'published'
      and (valid_to is null or valid_to > now())
    limit 1
  `.execute(db);
  const conflictRow = conflicting.rows[0];
  if (conflictRow !== undefined) {
    return { status: "conflict", existingPublicId: conflictRow.public_id };
  }

  const inserted = await sql<{ id: string; public_id: string }>`
    insert into relations (
      public_id, org_id, space_id, namespace_id, subject_id, relation_type_id, object_id,
      properties, valid_from, valid_to, visibility, confidence, created_by, status
    ) values (
      ${createId()}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId},
      ${subject.id}, ${typeId},
      ${object.id}, ${JSON.stringify(input.payload.properties ?? {})}::jsonb,
      now(), null, 'space', ${input.confidence}, ${input.createdBy}, 'published'
    )
    returning id, public_id
  `.execute(db);
  const row = inserted.rows[0];
  if (row === undefined) {
    return { status: "unsupported", reason: "relation_insert_failed" };
  }
  return {
    status: "published",
    targetType: "relation",
    targetId: Number(row.id),
    publicId: row.public_id,
  };
}

async function publishFact(db: Db, input: NormalizedPublishInput): Promise<PublishOutcome> {
  const predicate = typeof input.payload.predicate === "string" ? input.payload.predicate.trim() : "";
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(predicate)) {
    return { status: "unsupported", reason: "fact_payload_invalid" };
  }
  const value = parseFactValue(input.payload.value);
  if (value === undefined) {
    return { status: "unsupported", reason: "fact_payload_invalid" };
  }
  const validFrom =
    input.payload.valid_from === undefined ? new Date() : parseDate(input.payload.valid_from);
  const validTo =
    input.payload.valid_to === undefined || input.payload.valid_to === null
      ? null
      : parseDate(input.payload.valid_to);
  if (validFrom === undefined || validTo === undefined) {
    return { status: "unsupported", reason: "fact_payload_invalid" };
  }
  if (validTo !== null && validTo.getTime() <= validFrom.getTime()) {
    return { status: "unsupported", reason: "fact_payload_invalid" };
  }
  const visibility = parseVisibility(input.payload.visibility);
  if (visibility === undefined) {
    return { status: "unsupported", reason: "fact_payload_invalid" };
  }
  const subject = await resolvePayloadSubject(db, input, input.payload);
  if (subject === undefined) {
    return { status: "unsupported", reason: "fact_subject_unresolved" };
  }

  const overlaps = await sql<{
    id: string;
    public_id: string;
    object_type: string;
    object_value: string;
  }>`
    select id, public_id, object_type, object_value
    from facts
    where org_id = ${input.orgId}
      and coalesce(namespace_id, space_id) = ${input.namespaceId}
      and subject_id = ${subject.id}
      and predicate = ${predicate}
      and status = 'published'
      ${validTo === null ? sql`` : sql`and valid_from < ${validTo}`}
      and (valid_to is null or valid_to > ${validFrom})
    order by id
  `.execute(db);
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
    };
  }

  const typed = factColumns(value);
  const inserted = await sql<{ id: string; public_id: string }>`
    with inserted as (
      insert into facts (
        public_id, org_id, space_id, namespace_id, subject_id, predicate, object_type,
        object_value, valid_from, valid_to, recorded_at, visibility, confidence,
        created_by, status
      ) values (
        ${createId()}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId},
        ${subject.id}, ${predicate},
        ${value.type}::varchar, ${formatFactValue(value)}::text,
        ${validFrom}, ${validTo}, now(), ${visibility}, ${input.confidence},
        ${input.createdBy}, 'published'
      )
      returning id, public_id
    ), stored_value as (
      insert into fact_values (fact_id, value_type, text_value, number_value, time_value, bool_value)
      select inserted.id, ${value.type}::varchar, ${typed.text}::text,
             ${typed.number}::numeric, ${typed.time}::timestamptz, ${typed.bool}::boolean
      from inserted
      returning fact_id
    )
    select id, public_id from inserted
  `.execute(db);
  const row = inserted.rows[0];
  if (row === undefined) {
    return { status: "unsupported", reason: "fact_insert_failed" };
  }
  return {
    status: "published",
    targetType: "fact",
    targetId: Number(row.id),
    publicId: row.public_id,
  };
}

async function publishEvent(db: Db, input: NormalizedPublishInput): Promise<PublishOutcome> {
  const eventType =
    typeof input.payload.event_type === "string" ? input.payload.event_type.trim() : "";
  if (eventType === "" || eventType.length > 64) {
    return { status: "unsupported", reason: "event_payload_invalid" };
  }
  const occurredAt = parseDate(input.payload.occurred_at);
  if (occurredAt === undefined) {
    return { status: "unsupported", reason: "event_payload_invalid" };
  }
  const properties = input.payload.properties;
  if (
    properties !== undefined &&
    (properties === null || typeof properties !== "object" || Array.isArray(properties))
  ) {
    return { status: "unsupported", reason: "event_payload_invalid" };
  }
  const visibility = parseVisibility(input.payload.visibility);
  if (visibility === undefined) {
    return { status: "unsupported", reason: "event_payload_invalid" };
  }
  const subject = await resolvePayloadSubject(db, input, input.payload);
  if (subject === undefined) {
    return { status: "unsupported", reason: "event_subject_unresolved" };
  }

  const inserted = await sql<{ id: string; public_id: string }>`
    insert into events (
      public_id, org_id, space_id, namespace_id, event_type, subject_id, occurred_at,
      properties, confidence, visibility, created_by, status
    ) values (
      ${createId()}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId}, ${eventType},
      ${subject.id}, ${occurredAt}, ${JSON.stringify(properties ?? {})}::jsonb,
      ${input.confidence}, ${visibility}, ${input.createdBy}, 'published'
    )
    returning id, public_id
  `.execute(db);
  const row = inserted.rows[0];
  if (row === undefined) {
    return { status: "unsupported", reason: "event_insert_failed" };
  }
  return {
    status: "published",
    targetType: "event",
    targetId: Number(row.id),
    publicId: row.public_id,
  };
}

async function resolvePayloadSubject(
  db: Db,
  input: NormalizedPublishInput,
  payload: Record<string, unknown>,
): Promise<EntityRef | undefined> {
  const subjectId = toIdOrNull(payload.subject_id);
  if (subjectId !== null) {
    const result = await sql<{ id: string; public_id: string; status: string }>`
      select id, public_id, status from entities
      where id = ${subjectId}
        and org_id = ${input.orgId}
        and coalesce(namespace_id, space_id) = ${input.namespaceId}
        and merged_into is null
    `.execute(db);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    if (row.status !== "published") {
      await sql`
        update entities set status = 'published', updated_at = now()
        where id = ${row.id}
      `.execute(db);
    }
    return { id: Number(row.id), publicId: row.public_id, status: "published" };
  }
  const subjectName =
    typeof payload.subject_name === "string" ? payload.subject_name.trim() : "";
  if (subjectName === "") return undefined;
  return resolveEntity(db, input, subjectName, toIdOrNull(payload.subject_tag_id));
}

function parseFactValue(raw: unknown): FactValue | undefined {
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

function factColumns(value: FactValue): {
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
}

async function findEntity(
  db: Db,
  namespaceId: Id,
  classId: Id,
  normalized: string,
): Promise<EntityRef | undefined> {
  const result = await sql<{ id: string; public_id: string; status: string }>`
    select id, public_id, status from entities
    where coalesce(namespace_id, space_id) = ${namespaceId} and class_id = ${classId}
      and normalized_name = ${normalized} and merged_into is null
  `.execute(db);
  const row = result.rows[0];
  return row === undefined ? undefined : { id: Number(row.id), publicId: row.public_id, status: row.status };
}

async function resolveEntity(
  db: Db,
  input: NormalizedPublishInput,
  name: string,
  classId: Id | null,
): Promise<EntityRef | undefined> {
  const normalized = normalizeEntityName(name);
  const result = await sql<{ id: string; public_id: string; status: string }>`
    select id, public_id, status from entities
    where coalesce(namespace_id, space_id) = ${input.namespaceId} and normalized_name = ${normalized}
      and merged_into is null
      ${classId === null ? sql`` : sql`and class_id = ${classId}`}
    order by (status = 'published') desc, id
    limit 1
  `.execute(db);
  const row = result.rows[0];
  if (row !== undefined) {
    if (row.status !== "published") {
      await sql`update entities set status = 'published', updated_at = now() where id = ${row.id}`.execute(db);
    }
    return { id: Number(row.id), publicId: row.public_id, status: "published" };
  }
  if (classId === null) {
    return undefined;
  }
  // Relation arrived before its endpoint candidate was approved; publish the
  // endpoint so a usable edge exists.
  const outcome = await publishEntity(db, {
    ...input,
    targetType: "entity",
    payload: { class_id: classId, name, properties: {} },
  });
  if (outcome.status !== "published") {
    return undefined;
  }
  return { id: outcome.targetId, publicId: outcome.publicId, status: "published" };
}

function toIdOrNull(value: unknown): Id | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}
