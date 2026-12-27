import { sql, type Transaction } from "kysely";
import { createId, type Database, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  EntitySnapshot,
  EventSnapshot,
  FactSnapshot,
  GraphObjectSnapshotReader,
  RelationSnapshot,
} from "../application/graph-object-snapshot.js";
import type { PublishRecordInput } from "../application/knowledge-transactions.js";

const TARGET_TABLE = {
  entity: "entities",
  relation: "relations",
  fact: "facts",
  event: "events",
} as const;

/**
 * Shared `publish_records` insert; runs inside the caller's transaction.
 * When the bound EOV is omitted it is resolved from the target row, so delete
 * records must be written before the row is removed.
 */
export async function appendPublishRecord(
  trx: Transaction<Database>,
  input: PublishRecordInput,
): Promise<{ id: Id; publicId: string }> {
  let eovId = input.effectiveOntologyVersionId ?? null;
  if (input.effectiveOntologyVersionId === undefined) {
    const table = TARGET_TABLE[input.targetType];
    const result = await sql<{ effective_ontology_version_id: string | null }>`
      select effective_ontology_version_id from ${sql.table(table)} where id = ${input.targetId}
    `.execute(trx);
    const raw = result.rows[0]?.effective_ontology_version_id ?? null;
    eovId = raw === null ? null : Number(raw);
  }
  const publicId = createId();
  const inserted = await sql<{ id: string }>`
    insert into publish_records (
      public_id, org_id, namespace_id, target_type, target_id, target_public_id,
      version, action, published_by, reason,
      snapshot_before, snapshot_after, effective_ontology_version_id,
      actor_type, auto, policy_hash, restored_from
    ) values (
      ${publicId}, ${input.orgId}, ${input.namespaceId}, ${input.targetType},
      ${input.targetId}, ${input.targetPublicId}, ${input.version}, ${input.action},
      ${input.publishedBy}, ${input.reason},
      ${input.snapshotBefore === undefined || input.snapshotBefore === null ? null : JSON.stringify(input.snapshotBefore)}::jsonb,
      ${input.snapshotAfter === undefined || input.snapshotAfter === null ? null : JSON.stringify(input.snapshotAfter)}::jsonb,
      ${eovId},
      ${input.actorType ?? "user"}, ${input.auto ?? false}, ${input.policyHash ?? null},
      ${input.restoredFrom ?? null}
    )
    returning id
  `.execute(trx);
  return { id: Number(inserted.rows[0]!.id), publicId };
}

const iso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();
const num = (value: string | null): number | null => (value === null ? null : Number(value));

/** Hard-delete cleanup: evidence links are polymorphic and carry no FK. */
export async function deleteEvidenceLinks(
  trx: Transaction<Database>,
  targetType: "entity" | "relation" | "fact" | "event",
  targetId: Id,
): Promise<void> {
  await sql`
    delete from evidence_links where target_type = ${targetType} and target_id = ${targetId}
  `.execute(trx);
}

interface SnapshotRowBase {
  public_id: string;
  visibility: string;
  status: string;
  version: number;
  confidence: string | null;
  eov_public_id: string | null;
}

/**
 * Reads full versioned snapshots inside the caller's transaction. No ACL
 * filtering: snapshots are internal audit material captured at write time.
 */
export function createGraphObjectSnapshotReader(db: Db | Transaction<Database>): GraphObjectSnapshotReader {
  return {
    async entity(orgId, id): Promise<EntitySnapshot | null> {
      const result = await sql<SnapshotRowBase & {
        class_id: string;
        class_key: string;
        canonical_name: string;
        properties: Record<string, unknown>;
        merged_into_public_id: string | null;
      }>`
        select e.public_id, e.class_id, coalesce(e.class_key, lower(c.name)) as class_key,
               e.canonical_name, e.properties, e.visibility, e.status, e.version, e.confidence,
               m.public_id as merged_into_public_id, eov.public_id as eov_public_id
        from entities e
        join ontology_classes c on c.id = e.class_id
        left join entities m on m.id = e.merged_into
        left join ontology_effective_versions eov on eov.id = e.effective_ontology_version_id
        where e.org_id = ${orgId} and e.id = ${id}
      `.execute(db);
      const row = result.rows[0];
      if (row === undefined) return null;
      const aliases = await sql<{ alias: string; source: string }>`
        select alias, source from entity_aliases where entity_id = ${id} order by id
      `.execute(db);
      return {
        schema_version: 1,
        target_type: "entity",
        public_id: row.public_id,
        class_id: Number(row.class_id),
        class_key: row.class_key,
        name: row.canonical_name,
        properties: row.properties,
        visibility: row.visibility as EntitySnapshot["visibility"],
        status: row.status as EntitySnapshot["status"],
        version: row.version,
        confidence: num(row.confidence),
        merged_into: row.merged_into_public_id,
        effective_ontology_version_id: row.eov_public_id,
        aliases: aliases.rows.map((a) => ({ alias: a.alias, source: a.source })),
      };
    },

    async relation(orgId, id): Promise<RelationSnapshot | null> {
      const result = await sql<SnapshotRowBase & {
        relation_type_id: string;
        relation_key: string | null;
        subject_public_id: string;
        object_public_id: string;
        properties: Record<string, unknown>;
        valid_from: Date;
        valid_to: Date | null;
      }>`
        select r.public_id, r.relation_type_id, r.relation_key,
               s.public_id as subject_public_id, o.public_id as object_public_id,
               r.properties, r.valid_from, r.valid_to, r.visibility, r.status, r.version,
               r.confidence, eov.public_id as eov_public_id
        from relations r
        join entities s on s.id = r.subject_id
        join entities o on o.id = r.object_id
        left join ontology_effective_versions eov on eov.id = r.effective_ontology_version_id
        where r.org_id = ${orgId} and r.id = ${id}
      `.execute(db);
      const row = result.rows[0];
      if (row === undefined) return null;
      return {
        schema_version: 1,
        target_type: "relation",
        public_id: row.public_id,
        relation_type_id: Number(row.relation_type_id),
        relation_key: row.relation_key,
        subject_public_id: row.subject_public_id,
        object_public_id: row.object_public_id,
        properties: row.properties,
        valid_from: iso(row.valid_from),
        valid_to: row.valid_to === null ? null : iso(row.valid_to),
        visibility: row.visibility as RelationSnapshot["visibility"],
        status: row.status as RelationSnapshot["status"],
        version: row.version,
        confidence: num(row.confidence),
        effective_ontology_version_id: row.eov_public_id,
      };
    },

    async fact(orgId, id): Promise<FactSnapshot | null> {
      const result = await sql<SnapshotRowBase & {
        subject_public_id: string;
        predicate: string;
        property_key: string | null;
        property_id: string | null;
        value_type: string;
        text_value: string | null;
        number_value: string | null;
        time_value: Date | null;
        bool_value: boolean | null;
        valid_from: Date;
        valid_to: Date | null;
        recorded_at: Date;
      }>`
        select f.public_id, e.public_id as subject_public_id, f.predicate,
               f.property_key, f.property_id, f.valid_from, f.valid_to, f.recorded_at,
               f.visibility, f.status, f.version, f.confidence, eov.public_id as eov_public_id,
               v.value_type, v.text_value, v.number_value, v.time_value, v.bool_value
        from facts f
        join fact_values v on v.fact_id = f.id
        join entities e on e.id = f.subject_id
        left join ontology_effective_versions eov on eov.id = f.effective_ontology_version_id
        where f.org_id = ${orgId} and f.id = ${id}
      `.execute(db);
      const row = result.rows[0];
      if (row === undefined) return null;
      return {
        schema_version: 1,
        target_type: "fact",
        public_id: row.public_id,
        subject_public_id: row.subject_public_id,
        predicate: row.predicate,
        property_key: row.property_key,
        property_id: row.property_id === null ? null : Number(row.property_id),
        value: factValue(row),
        valid_from: iso(row.valid_from),
        valid_to: row.valid_to === null ? null : iso(row.valid_to),
        recorded_at: iso(row.recorded_at),
        visibility: row.visibility as FactSnapshot["visibility"],
        status: row.status as FactSnapshot["status"],
        version: row.version,
        confidence: num(row.confidence),
        effective_ontology_version_id: row.eov_public_id,
      };
    },

    async event(orgId, id): Promise<EventSnapshot | null> {
      const result = await sql<SnapshotRowBase & {
        subject_public_id: string;
        event_type: string;
        occurred_at: Date;
        recorded_at: Date;
        properties: Record<string, unknown>;
      }>`
        select ev.public_id, e.public_id as subject_public_id, ev.event_type,
               ev.occurred_at, ev.recorded_at, ev.properties,
               ev.visibility, ev.status, ev.version, ev.confidence, eov.public_id as eov_public_id
        from events ev
        join entities e on e.id = ev.subject_id
        left join ontology_effective_versions eov on eov.id = ev.effective_ontology_version_id
        where ev.org_id = ${orgId} and ev.id = ${id}
      `.execute(db);
      const row = result.rows[0];
      if (row === undefined) return null;
      return {
        schema_version: 1,
        target_type: "event",
        public_id: row.public_id,
        subject_public_id: row.subject_public_id,
        event_type: row.event_type,
        occurred_at: iso(row.occurred_at),
        recorded_at: iso(row.recorded_at),
        properties: row.properties,
        visibility: row.visibility as EventSnapshot["visibility"],
        status: row.status as EventSnapshot["status"],
        version: row.version,
        confidence: num(row.confidence),
        effective_ontology_version_id: row.eov_public_id,
      };
    },
  };
}

function factValue(row: {
  value_type: string;
  text_value: string | null;
  number_value: string | null;
  time_value: Date | null;
  bool_value: boolean | null;
}): FactSnapshot["value"] {
  switch (row.value_type) {
    case "string":
      return { type: "string", value: row.text_value ?? "" };
    case "number":
      return { type: "number", value: Number(row.number_value ?? 0) };
    case "time":
      return { type: "time", value: iso(row.time_value ?? new Date(0)) };
    case "bool":
      return { type: "bool", value: row.bool_value === true };
    default:
      throw new Error(`unknown fact value type: ${row.value_type}`);
  }
}
