import { sql } from "kysely";
import { createId, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { normalizeEntityName } from "../domain/entity.js";

export interface PublishCandidateInput {
  orgId: Id;
  spaceId: Id;
  createdBy: Id;
  targetType: string;
  payload: Record<string, unknown>;
  confidence: number | null;
}

export type PublishOutcome =
  | { status: "published"; targetType: "entity" | "relation"; targetId: Id; publicId: string }
  | { status: "conflict"; existingPublicId: string }
  | { status: "unsupported"; reason: string };

/**
 * Authoritative publish path for candidates: writes `entities` / `relations`
 * as `published` and detects conflicting live relations. Curation calls this
 * through a port so it never touches semantic tables itself.
 */
export function createGraphPublicationWriter(db: Db): {
  publish(input: PublishCandidateInput): Promise<PublishOutcome>;
  deprecate(input: { orgId: Id; spaceId: Id; targetType: string; targetId: Id }): Promise<void>;
} {
  return {
    publish(input) {
      if (input.targetType === "entity") return publishEntity(db, input);
      if (input.targetType === "relation") return publishRelation(db, input);
      return Promise.resolve({ status: "unsupported", reason: "target_type_unsupported" });
    },
    async deprecate(input) {
      const table = input.targetType === "entity" ? "entities" : input.targetType === "relation" ? "relations" : null;
      if (table === null) return;
      await sql`
        update ${sql.table(table)} set status = 'deprecated', updated_at = now()
        where id = ${input.targetId} and space_id = ${input.spaceId}
      `.execute(db);
    },
  };
}

async function publishEntity(db: Db, input: PublishCandidateInput): Promise<PublishOutcome> {
  const classId = Number(input.payload.class_id);
  const name = String(input.payload.name ?? "").trim();
  if (!Number.isInteger(classId) || name === "") {
    return { status: "unsupported", reason: "entity_payload_invalid" };
  }
  const properties = (input.payload.properties as Record<string, unknown> | undefined) ?? {};
  const normalized = normalizeEntityName(name);

  const existing = await findEntity(db, input.spaceId, classId, normalized);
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
      public_id, org_id, space_id, class_id, canonical_name, normalized_name,
      properties, visibility, confidence, created_by, status
    ) values (
      ${createId()}, ${input.orgId}, ${input.spaceId}, ${classId}, ${name},
      ${normalized}, ${JSON.stringify(properties)}::jsonb, 'space',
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
  const raced = await findEntity(db, input.spaceId, classId, normalized);
  if (raced === undefined) {
    return { status: "unsupported", reason: "entity_insert_conflict" };
  }
  return { status: "published", targetType: "entity", targetId: raced.id, publicId: raced.publicId };
}

async function publishRelation(db: Db, input: PublishCandidateInput): Promise<PublishOutcome> {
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
    where space_id = ${input.spaceId}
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
      public_id, org_id, space_id, subject_id, relation_type_id, object_id,
      properties, valid_from, valid_to, visibility, confidence, created_by, status
    ) values (
      ${createId()}, ${input.orgId}, ${input.spaceId}, ${subject.id}, ${typeId},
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

interface EntityRef {
  id: Id;
  publicId: string;
  status: string;
}

async function findEntity(
  db: Db,
  spaceId: Id,
  classId: Id,
  normalized: string,
): Promise<EntityRef | undefined> {
  const result = await sql<{ id: string; public_id: string; status: string }>`
    select id, public_id, status from entities
    where space_id = ${spaceId} and class_id = ${classId}
      and normalized_name = ${normalized} and merged_into is null
  `.execute(db);
  const row = result.rows[0];
  return row === undefined ? undefined : { id: Number(row.id), publicId: row.public_id, status: row.status };
}

async function resolveEntity(
  db: Db,
  input: PublishCandidateInput,
  name: string,
  classId: Id | null,
): Promise<EntityRef | undefined> {
  const normalized = normalizeEntityName(name);
  const result = await sql<{ id: string; public_id: string; status: string }>`
    select id, public_id, status from entities
    where space_id = ${input.spaceId} and normalized_name = ${normalized}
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
