import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { NamespaceFixture } from "./fixtures.js";

export interface Seed {
  id: Id;
  publicId: string;
}

const shortId = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

/** Raw published relation between two seeded entities (RELATED_TO core type by default). */
export async function seedRelation(
  db: Db,
  f: NamespaceFixture,
  subject: Seed,
  object: Seed,
  relationTypeId?: Id,
): Promise<Seed> {
  let typeId = relationTypeId;
  if (typeId === undefined) {
    const type = await sql<{ id: string }>`
      select id from ontology_relations where name = 'RELATED_TO' limit 1
    `.execute(db);
    typeId = Number(type.rows[0]!.id);
  }
  const row = await sql<{ id: string; publicId: string }>`
    insert into relations
      (public_id, org_id, namespace_id, subject_id, relation_type_id, object_id, visibility, status, created_by)
    values
      (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${subject.id}, ${typeId}, ${object.id},
       'space', 'published', ${f.userId})
    returning id, public_id as "publicId"
  `.execute(db);
  return { id: Number(row.rows[0]!.id), publicId: row.rows[0]!.publicId };
}

/** Legacy relation type without a relation_key (pre-v3.6 rows). */
export async function seedLegacyRelationType(db: Db, ontologyId: Id, name: string): Promise<Id> {
  const row = await sql<{ id: string }>`
    insert into ontology_relations (ontology_id, name, relation_key)
    values (${ontologyId}, ${name}, null) returning id
  `.execute(db);
  return Number(row.rows[0]!.id);
}

export async function seedFact(
  db: Db,
  f: NamespaceFixture,
  subject: Seed,
  predicate: string,
  value: string,
): Promise<Seed> {
  const row = await sql<{ id: string; publicId: string }>`
    insert into facts
      (public_id, org_id, namespace_id, subject_id, predicate, object_type, object_value, visibility, status, created_by)
    values
      (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${subject.id}, ${predicate}, 'string', ${value},
       'space', 'published', ${f.userId})
    returning id, public_id as "publicId"
  `.execute(db);
  const id = Number(row.rows[0]!.id);
  await sql`
    insert into fact_values (fact_id, value_type, text_value) values (${id}, 'string', ${value})
  `.execute(db);
  return { id, publicId: row.rows[0]!.publicId };
}

export async function seedEvent(db: Db, f: NamespaceFixture, subject: Seed): Promise<Seed> {
  const row = await sql<{ id: string; publicId: string }>`
    insert into events
      (public_id, org_id, namespace_id, event_type, subject_id, occurred_at, visibility, status, created_by)
    values
      (${shortId()}, ${f.orgId}, ${f.namespaceId}, 'signed', ${subject.id}, now(),
       'space', 'published', ${f.userId})
    returning id, public_id as "publicId"
  `.execute(db);
  return { id: Number(row.rows[0]!.id), publicId: row.rows[0]!.publicId };
}

export async function seedAlias(
  db: Db,
  f: NamespaceFixture,
  entity: Seed,
  alias: string,
): Promise<Seed> {
  const row = await sql<{ id: string; publicId: string }>`
    insert into entity_aliases
      (public_id, org_id, namespace_id, entity_id, alias, normalized_alias, source)
    values
      (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${entity.id}, ${alias},
       ${alias.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim()}, 'manual')
    returning id, public_id as "publicId"
  `.execute(db);
  return { id: Number(row.rows[0]!.id), publicId: row.rows[0]!.publicId };
}

/** Document/passage/evidence chain plus one link onto the target object. */
export async function seedEvidenceLink(
  db: Db,
  f: NamespaceFixture,
  targetType: "entity" | "relation" | "fact" | "event",
  target: Seed,
): Promise<{
  linkId: Id;
  evidencePublicId: string;
  documentPublicId: string;
  passagePublicId: string;
}> {
  const doc = await sql<{ id: string; publicId: string }>`
    insert into documents (public_id, org_id, namespace_id, title, status, created_by)
    values (${shortId()}, ${f.orgId}, ${f.namespaceId}, 'doc', 'active', ${f.userId})
    returning id, public_id as "publicId"
  `.execute(db);
  const documentId = Number(doc.rows[0]!.id);
  const version = await sql<{ id: string }>`
    insert into document_versions
      (public_id, org_id, namespace_id, document_id, version_no, content_hash, storage_uri)
    values (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${documentId}, 1, ${shortId()}, 's3://test')
    returning id
  `.execute(db);
  const versionId = Number(version.rows[0]!.id);
  const passage = await sql<{ id: string; publicId: string }>`
    insert into passages
      (public_id, org_id, namespace_id, document_id, document_version_id, section_no, content, status)
    values (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${documentId}, ${versionId}, 1, 'passage text', 'active')
    returning id, public_id as "publicId"
  `.execute(db);
  const evidence = await sql<{ id: string; publicId: string }>`
    insert into evidences
      (public_id, org_id, namespace_id, document_id, document_version_id, passage_id, block_id,
       evidence_type, content, content_hash, status)
    values
      (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${documentId}, ${versionId},
       ${Number(passage.rows[0]!.id)}, ${shortId()},
       'document_passage', 'evidence summary', ${shortId()}, 'active')
    returning id, public_id as "publicId"
  `.execute(db);
  const link = await sql<{ id: string }>`
    insert into evidence_links (evidence_id, target_type, target_id, relation)
    values (${Number(evidence.rows[0]!.id)}, ${targetType}, ${target.id}, 'supports')
    returning id
  `.execute(db);
  return {
    linkId: Number(link.rows[0]!.id),
    evidencePublicId: evidence.rows[0]!.publicId,
    documentPublicId: doc.rows[0]!.publicId,
    passagePublicId: passage.rows[0]!.publicId,
  };
}
