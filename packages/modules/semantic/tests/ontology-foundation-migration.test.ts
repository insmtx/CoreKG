import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  destroyDb,
  discoverMigrations,
  runMigrations,
  splitStatements,
  type Db,
} from "@corekg/framework";
import { createNamespace, type NamespaceFixture } from "./support/fixtures.js";
import { describeDb, useTestDb } from "./support/db.js";

const MIGRATIONS_DIR = join(import.meta.dirname, "../../../../database/migrations");

interface GraphFixture extends NamespaceFixture {
  graphId: number;
  localOntologyId: number;
}

/** One customer family plus a graph with its local (mutable) ontology. */
async function graphFixture(db: Db): Promise<GraphFixture> {
  const f = await createNamespace(db);
  const local = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name, version)
    values (${`ont${randomBytes(6).toString("hex")}`}, 'customer', ${f.orgId},
            ${`graph:${f.namespacePublicId}`}, 1)
    returning id
  `.execute(db);
  const graph = await sql<{ id: string }>`
    insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, created_by)
    values (${`gph${randomBytes(6).toString("hex")}`}, ${f.orgId}, ${f.namespaceId},
            ${Number(local.rows[0]!.id)}, ${`graph ${f.namespacePublicId}`}, ${f.userId})
    returning id
  `.execute(db);
  return {
    ...f,
    graphId: Number(graph.rows[0]!.id),
    localOntologyId: Number(local.rows[0]!.id),
  };
}

async function insertFamily(db: Db, orgId: number, name: string): Promise<number> {
  const result = await sql<{ id: string }>`
    insert into ontology_families (public_id, layer, org_id, name)
    values (${`fam${randomBytes(6).toString("hex")}`}, 'customer', ${orgId}, ${name})
    returning id
  `.execute(db);
  return Number(result.rows[0]!.id);
}

async function insertVersion(
  db: Db,
  familyId: number,
  orgId: number,
  name: string,
  version: number,
  status: "draft" | "published",
): Promise<number> {
  const result = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name, version, status, ontology_family_id, published_at)
    values (${`ont${randomBytes(6).toString("hex")}`}, 'customer', ${orgId}, ${name}, ${version},
            ${status}, ${familyId}, ${status === "published" ? sql`now()` : sql`null`})
    returning id
  `.execute(db);
  return Number(result.rows[0]!.id);
}

async function insertEov(db: Db, f: GraphFixture, hash: string): Promise<number> {
  const result = await sql<{ id: string }>`
    insert into ontology_effective_versions (
      public_id, org_id, namespace_id, graph_id, content_hash, resolved_view, created_by
    ) values (
      ${`eov${randomBytes(6).toString("hex")}`}, ${f.orgId}, ${f.namespaceId}, ${f.graphId},
      ${hash}, ${JSON.stringify({ schema_version: 1, classes: [], members: [] })}::jsonb, ${f.userId}
    ) returning id
  `.execute(db);
  return Number(result.rows[0]!.id);
}

async function addClass(db: Db, ontologyId: number, name: string): Promise<number> {
  const result = await sql<{ id: string }>`
    insert into ontology_classes (ontology_id, name, class_key)
    values (${ontologyId}, ${name}, ${name.toLowerCase()})
    returning id
  `.execute(db);
  return Number(result.rows[0]!.id);
}

describeDb("v3.6 ontology foundation migration", () => {
  const getDb = useTestDb();

  it("applies the stage-0 migrations and seeds families, keys and the industry ontology", async () => {
    const db = getDb();
    const applied = await sql<{ version: string }>`
      select version from v3_schema_migrations
      where version in (
        'v3.6_0002__create_ontology_foundation',
        'v3.6_0003__create_entity_operations',
        'v3.6_0004__guard_entity_operations'
      )
      order by version
    `.execute(db);
    expect(applied.rows.map((row) => row.version)).toEqual([
      "v3.6_0002__create_ontology_foundation",
      "v3.6_0003__create_entity_operations",
      "v3.6_0004__guard_entity_operations",
    ]);

    const platform = await sql<{ id: string; status: string; family_id: string | null }>`
      select id, status, ontology_family_id as family_id
      from ontologies where layer = 'platform' and name = 'core'
    `.execute(db);
    expect(platform.rows).toHaveLength(1);
    expect(platform.rows[0]!.status).toBe("published");
    expect(platform.rows[0]!.family_id).not.toBeNull();

    const keys = await sql<{ count: string }>`
      select count(*)::text as count from ontology_classes c
      join ontologies o on o.id = c.ontology_id
      where o.layer = 'platform' and c.class_key is null
    `.execute(db);
    expect(keys.rows[0]!.count).toBe("0");

    const industry = await sql<{ id: string; status: string; family_layer: string }>`
      select o.id, o.status, f.layer as family_layer
      from ontologies o
      join ontology_families f on f.id = o.ontology_family_id
      where o.layer = 'industry'
    `.execute(db);
    expect(industry.rows.length).toBeGreaterThanOrEqual(1);
    expect(industry.rows[0]!.status).toBe("published");
    expect(industry.rows[0]!.family_layer).toBe("industry");
  });

  it("creates family, published version, EOV, member and binding event", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const familyId = await insertFamily(db, f.orgId, "customer ontology");
    const versionId = await insertVersion(db, familyId, f.orgId, "customer ontology", 1, "draft");
    const classId = await addClass(db, versionId, "Person");
    await sql`
      update ontologies set status = 'published', published_at = now() where id = ${versionId}
    `.execute(db);

    const eovId = await insertEov(db, f, "hash-a");
    await sql`
      insert into ontology_effective_version_members (effective_version_id, ontology_version_id)
      values (${eovId}, ${versionId})
    `.execute(db);
    await sql`
      insert into graph_ontology_binding_events (graph_id, to_effective_version_id, change_kind, actor_id)
      values (${f.graphId}, ${eovId}, 'initial', ${f.userId})
    `.execute(db);
    await sql`
      update knowledge_graphs set ontology_binding_id = ${eovId} where id = ${f.graphId}
    `.execute(db);

    const resolved = await sql<{ content_hash: string; version_id: string; class_key: string }>`
      select e.content_hash, m.ontology_version_id as version_id, c.class_key
      from ontology_effective_versions e
      join ontology_effective_version_members m on m.effective_version_id = e.id
      join ontology_classes c on c.ontology_id = m.ontology_version_id
      where e.id = ${eovId}
    `.execute(db);
    expect(resolved.rows).toEqual([
      { content_hash: "hash-a", version_id: String(versionId), class_key: "person" },
    ]);
    expect(classId).toBeGreaterThan(0);
  });

  it("rejects member references to draft or archived versions at insert time", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const familyId = await insertFamily(db, f.orgId, "eligibility");
    const draftId = await insertVersion(db, familyId, f.orgId, "eligibility", 1, "draft");
    const eovId = await insertEov(db, f, "hash-draft");
    await expect(
      sql`
        insert into ontology_effective_version_members (effective_version_id, ontology_version_id)
        values (${eovId}, ${draftId})
      `.execute(db),
    ).rejects.toThrow(/published/);

    // Publish then archive: a new member reference to the archived row is rejected.
    await sql`update ontologies set status = 'published', published_at = now() where id = ${draftId}`.execute(db);
    await sql`update ontologies set status = 'archived' where id = ${draftId}`.execute(db);
    const otherEov = await insertEov(db, f, "hash-archived");
    await expect(
      sql`
        insert into ontology_effective_version_members (effective_version_id, ontology_version_id)
        values (${otherEov}, ${draftId})
      `.execute(db),
    ).rejects.toThrow(/published/);
  });

  it("keeps historical members and EOV resolution valid after the target version is archived", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const familyId = await insertFamily(db, f.orgId, "lifecycle");
    const v1 = await insertVersion(db, familyId, f.orgId, "lifecycle", 1, "draft");
    await addClass(db, v1, "Person");
    await sql`update ontologies set status = 'published', published_at = now() where id = ${v1}`.execute(db);
    const eov1 = await insertEov(db, f, "hash-v1");
    await sql`
      insert into ontology_effective_version_members (effective_version_id, ontology_version_id)
      values (${eov1}, ${v1})
    `.execute(db);

    // Publish v2: archive v1 first (one published version per family), then promote the draft.
    const v2 = await insertVersion(db, familyId, f.orgId, "lifecycle", 2, "draft");
    await sql`update ontologies set status = 'archived' where id = ${v1}`.execute(db);
    await sql`update ontologies set status = 'published', published_at = now() where id = ${v2}`.execute(db);

    const member = await sql<{ ontology_version_id: string; status: string }>`
      select m.ontology_version_id, o.status
      from ontology_effective_version_members m
      join ontologies o on o.id = m.ontology_version_id
      where m.effective_version_id = ${eov1}
    `.execute(db);
    expect(member.rows).toEqual([{ ontology_version_id: String(v1), status: "archived" }]);

    const view = await sql<{ content_hash: string; resolved_view: { schema_version: number } }>`
      select content_hash, resolved_view from ontology_effective_versions where id = ${eov1}
    `.execute(db);
    expect(view.rows[0]!.content_hash).toBe("hash-v1");
    expect(view.rows[0]!.resolved_view.schema_version).toBe(1);

    // One published version per family: promoting a second draft without archiving fails.
    const v3 = await insertVersion(db, familyId, f.orgId, "lifecycle", 3, "draft");
    await expect(
      sql`update ontologies set status = 'published', published_at = now() where id = ${v3}`.execute(db),
    ).rejects.toThrow();
  });

  it("forbids mutating or deleting published/archived versions and their child rows", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const familyId = await insertFamily(db, f.orgId, "immutable");
    const versionId = await insertVersion(db, familyId, f.orgId, "immutable", 1, "draft");
    const classId = await addClass(db, versionId, "Person");
    const property = await sql<{ id: string }>`
      insert into ontology_properties (class_id, name, property_key, type, required)
      values (${classId}, 'name', 'name', 'string', true) returning id
    `.execute(db);
    const relation = await sql<{ id: string }>`
      insert into ontology_relations (ontology_id, name, relation_key)
      values (${versionId}, 'KNOWS', 'knows') returning id
    `.execute(db);
    const propertyId = Number(property.rows[0]!.id);
    const relationId = Number(relation.rows[0]!.id);
    await sql`update ontologies set status = 'published', published_at = now() where id = ${versionId}`.execute(db);

    await expect(sql`update ontologies set name = 'renamed' where id = ${versionId}`.execute(db)).rejects.toThrow();
    await expect(sql`delete from ontologies where id = ${versionId}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_classes set name = 'Human' where id = ${classId}`.execute(db)).rejects.toThrow();
    await expect(sql`delete from ontology_classes where id = ${classId}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_properties set required = false where id = ${propertyId}`.execute(db)).rejects.toThrow();
    await expect(sql`delete from ontology_properties where id = ${propertyId}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_relations set name = 'LIKES' where id = ${relationId}`.execute(db)).rejects.toThrow();
    await expect(sql`delete from ontology_relations where id = ${relationId}`.execute(db)).rejects.toThrow();
    await expect(addClass(db, versionId, "Organization")).rejects.toThrow();

    // Archiving is a lifecycle change only: content stays immutable afterwards.
    await sql`update ontologies set status = 'archived' where id = ${versionId}`.execute(db);
    await expect(sql`update ontologies set description = 'changed' where id = ${versionId}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_classes set description = 'changed' where id = ${classId}`.execute(db)).rejects.toThrow();
    await expect(sql`delete from ontologies where id = ${versionId}`.execute(db)).rejects.toThrow();
    // Archived content is still readable for historical resolution.
    const readable = await sql<{ name: string }>`
      select name from ontology_classes where id = ${classId}
    `.execute(db);
    expect(readable.rows[0]!.name).toBe("Person");
  });

  it("blocks re-parenting child rows out of (or into) published/archived versions", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const familyId = await insertFamily(db, f.orgId, "reparent");
    const pub = await insertVersion(db, familyId, f.orgId, "reparent", 1, "draft");
    const pubClass = await addClass(db, pub, "Person");
    const property = (classId: number, name: string) => sql<{ id: string }>`
      insert into ontology_properties (class_id, name, property_key, type, required)
      values (${classId}, ${name}, ${name}, 'string', true) returning id
    `.execute(db);
    const pubProp = Number((await property(pubClass, "name")).rows[0]!.id);
    const relation = (ontologyId: number, name: string) => sql<{ id: string }>`
      insert into ontology_relations (ontology_id, name, relation_key)
      values (${ontologyId}, ${name}, ${name.toLowerCase()}) returning id
    `.execute(db);
    const pubRel = Number((await relation(pub, "KNOWS")).rows[0]!.id);
    const rule = await sql<{ id: string }>`
      insert into ontology_rules (ontology_id, expr) values (${pub}, 'name != ''''') returning id
    `.execute(db);
    const pubRule = Number(rule.rows[0]!.id);
    await sql`update ontologies set status = 'published', published_at = now() where id = ${pub}`.execute(db);
    // v3.6_0008 allows one draft per family, so the editable draft is created
    // after the promotion; the immutability assertions below are unchanged.
    const draft = await insertVersion(db, familyId, f.orgId, "reparent", 2, "draft");
    const draftClass = await addClass(db, draft, "Organization");
    const draftProp = Number((await property(draftClass, "label")).rows[0]!.id);
    const draftRel = Number((await relation(draft, "LIKES")).rows[0]!.id);

    // Re-parenting OUT of the published version mutates immutable content.
    await expect(sql`update ontology_classes set ontology_id = ${draft} where id = ${pubClass}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_properties set class_id = ${draftClass} where id = ${pubProp}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_relations set ontology_id = ${draft} where id = ${pubRel}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_rules set ontology_id = ${draft} where id = ${pubRule}`.execute(db)).rejects.toThrow();
    // Re-parenting INTO the published version is equally forbidden.
    await expect(sql`update ontology_classes set ontology_id = ${pub} where id = ${draftClass}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_properties set class_id = ${pubClass} where id = ${draftProp}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_relations set ontology_id = ${pub} where id = ${draftRel}`.execute(db)).rejects.toThrow();
    await expect(sql`insert into ontology_rules (ontology_id, expr) values (${pub}, 'true')`.execute(db)).rejects.toThrow();
    // Direct rules immutability (content, delete).
    await expect(sql`update ontology_rules set expr = 'false' where id = ${pubRule}`.execute(db)).rejects.toThrow();
    await expect(sql`delete from ontology_rules where id = ${pubRule}`.execute(db)).rejects.toThrow();

    // Archived versions keep the same guard.
    await sql`update ontologies set status = 'archived' where id = ${pub}`.execute(db);
    await expect(sql`update ontology_classes set ontology_id = ${draft} where id = ${pubClass}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_properties set class_id = ${draftClass} where id = ${pubProp}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_relations set ontology_id = ${draft} where id = ${pubRel}`.execute(db)).rejects.toThrow();
    await expect(sql`update ontology_rules set ontology_id = ${draft} where id = ${pubRule}`.execute(db)).rejects.toThrow();
    // Draft rows remain freely re-parentable between draft versions (a second
    // family, since each family holds at most one draft).
    const family2 = await insertFamily(db, f.orgId, "reparent2");
    const draft2 = await insertVersion(db, family2, f.orgId, "reparent2", 1, "draft");
    await sql`update ontology_classes set ontology_id = ${draft2} where id = ${draftClass}`.execute(db);
    await sql`update ontology_properties set class_id = ${draftClass} where id = ${draftProp}`.execute(db);
  });

  it("allows at most one draft per family (v3.6_0008)", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const familyId = await insertFamily(db, f.orgId, "single draft");
    await insertVersion(db, familyId, f.orgId, "single draft", 1, "draft");
    await expect(insertVersion(db, familyId, f.orgId, "single draft", 2, "draft")).rejects.toThrow();
    // Legacy graph-local rows (no family) are exempt from the guard.
    for (const name of ["graph:local-a", "graph:local-b"]) {
      await sql`
        insert into ontologies (public_id, layer, org_id, name, version, status)
        values (${`ont${randomBytes(6).toString("hex")}`}, 'customer', ${f.orgId}, ${name}, 1, 'draft')
      `.execute(db);
    }
  });

  it("allows draft edits but keeps logical keys immutable once set", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const familyId = await insertFamily(db, f.orgId, "draft edits");
    const versionId = await insertVersion(db, familyId, f.orgId, "draft edits", 1, "draft");
    const classId = await addClass(db, versionId, "Person");
    await sql`update ontologies set name = 'renamed draft' where id = ${versionId}`.execute(db);
    await sql`update ontology_classes set name = 'Human' where id = ${classId}`.execute(db);
    await expect(
      sql`update ontology_classes set class_key = 'human' where id = ${classId}`.execute(db),
    ).rejects.toThrow(/class_key/);
    // Publishing may not change content, only status and published_at.
    await expect(
      sql`update ontologies set status = 'published', published_at = now(), name = 'sneaky' where id = ${versionId}`.execute(db),
    ).rejects.toThrow();
  });

  it("forbids UPDATE/DELETE on EOV, member and binding event rows", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const familyId = await insertFamily(db, f.orgId, "append only");
    const versionId = await insertVersion(db, familyId, f.orgId, "append only", 1, "published");
    const eovId = await insertEov(db, f, "hash-append");
    await sql`
      insert into ontology_effective_version_members (effective_version_id, ontology_version_id)
      values (${eovId}, ${versionId})
    `.execute(db);
    const event = await sql<{ id: string }>`
      insert into graph_ontology_binding_events (graph_id, to_effective_version_id, change_kind)
      values (${f.graphId}, ${eovId}, 'initial') returning id
    `.execute(db);
    const eventId = Number(event.rows[0]!.id);

    await expect(sql`update ontology_effective_versions set content_hash = 'x' where id = ${eovId}`.execute(db)).rejects.toThrow();
    await expect(sql`delete from ontology_effective_versions where id = ${eovId}`.execute(db)).rejects.toThrow();
    await expect(
      sql`update ontology_effective_version_members set ontology_version_id = ${versionId} where effective_version_id = ${eovId}`.execute(db),
    ).rejects.toThrow();
    await expect(
      sql`delete from ontology_effective_version_members where effective_version_id = ${eovId}`.execute(db),
    ).rejects.toThrow();
    await expect(sql`update graph_ontology_binding_events set change_kind = 'upgrade' where id = ${eventId}`.execute(db)).rejects.toThrow();
    await expect(sql`delete from graph_ontology_binding_events where id = ${eventId}`.execute(db)).rejects.toThrow();
  });

  it("rejects parent_family_id pointing at a version row instead of a family", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const familyId = await insertFamily(db, f.orgId, "parent check");
    const versionId = await insertVersion(db, familyId, f.orgId, "parent check", 1, "draft");
    const clash = await sql<{ count: string }>`
      select count(*)::text as count from ontology_families where id = ${versionId}
    `.execute(db);
    expect(clash.rows[0]!.count).toBe("0");
    await expect(
      sql`
        insert into ontologies (public_id, layer, org_id, name, version, ontology_family_id, parent_family_id)
        values (${`ont${randomBytes(6).toString("hex")}`}, 'customer', ${f.orgId}, 'child', 1, ${familyId}, ${versionId})
      `.execute(db),
    ).rejects.toThrow();
    // Referencing the family id is accepted.
    await sql`
      insert into ontologies (public_id, layer, org_id, name, version, ontology_family_id, parent_family_id)
      values (${`ont${randomBytes(6).toString("hex")}`}, 'customer', ${f.orgId}, 'child', 1, ${familyId}, ${familyId})
    `.execute(db);
  });

  it("enforces the merged invariant and entity operation status enums", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const klass = await sql<{ id: string }>`
      select c.id from ontology_classes c
      join ontologies o on o.id = c.ontology_id
      where o.layer = 'platform' and c.name = 'Person'
    `.execute(db);
    const classId = Number(klass.rows[0]!.id);
    const insertEntity = (status: string, mergedInto: number | null) => sql<{ id: string }>`
      insert into entities (public_id, org_id, namespace_id, class_id, canonical_name, normalized_name, status, merged_into)
      values (${`ent${randomBytes(6).toString("hex")}`}, ${f.orgId}, ${f.namespaceId}, ${classId},
              ${`e ${randomBytes(4).toString("hex")}`}, ${`e ${randomBytes(4).toString("hex")}`}, ${status}, ${mergedInto})
      returning id
    `.execute(db);
    const canonical = await insertEntity("active", null);
    const canonicalId = Number(canonical.rows[0]!.id);

    await expect(insertEntity("deprecated", canonicalId)).rejects.toThrow();
    await expect(insertEntity("merged", null)).rejects.toThrow();
    await expect(insertEntity("merged", canonicalId)).resolves.toBeDefined();

    const operation = await sql<{ id: string }>`
      insert into entity_operations (
        public_id, org_id, namespace_id, operation_type, idempotency_key, actor_id, reason
      ) values (
        ${`op${randomBytes(6).toString("hex")}`}, ${f.orgId}, ${f.namespaceId}, 'merge',
        ${`key-${randomBytes(6).toString("hex")}`}, ${f.userId}, 'test'
      ) returning id
    `.execute(db);
    const operationId = Number(operation.rows[0]!.id);
    await sql`
      insert into entity_operation_changes (
        operation_id, target_type, target_id, target_public_id, change_action,
        before_state, after_state, before_version, after_version
      ) values (
        ${operationId}, 'entity', ${canonicalId}, 'ent000000001', 'merged_redirect',
        ${JSON.stringify({ schema_version: 1 })}::jsonb, ${JSON.stringify({ schema_version: 1 })}::jsonb, 1, 2
      )
    `.execute(db);
    await expect(
      sql`update entity_operations set status = 'failed' where id = ${operationId}`.execute(db),
    ).rejects.toThrow();
    await expect(
      sql`
        insert into entity_operations (public_id, org_id, namespace_id, operation_type, idempotency_key, status)
        values (${`op${randomBytes(6).toString("hex")}`}, ${f.orgId}, ${f.namespaceId}, 'merge',
                ${`key-${randomBytes(6).toString("hex")}`}, 'failed')
      `.execute(db),
    ).rejects.toThrow();
    await expect(
      sql`update entity_operation_changes set revert_status = 'done' where operation_id = ${operationId}`.execute(db),
    ).rejects.toThrow();
  });
});

/**
 * Backfill leg: apply everything before v3.6_0002, insert legacy rows, then
 * finish the migrations and assert normalization/key backfill on real data.
 */
const url = process.env.TEST_DATABASE_URL;
const backfillSchema = `semantic_backfill_${randomBytes(4).toString("hex")}`;

(url === undefined ? describe.skip : describe)("v3.6 ontology foundation backfill", () => {
  let db: Db | undefined;
  let legacyClassId = 0;
  let legacyPropertyId = 0;
  let legacyRelationTypeId = 0;
  let liveEntityId = 0;
  let mergedEntityId = 0;
  let deprecatedEntityId = 0;
  let factId = 0;

  beforeAll(async () => {
    if (url === undefined) return;
    const admin = createDb(url);
    await sql`create schema ${sql.id(backfillSchema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url);
    scoped.searchParams.set("options", `-c search_path=${backfillSchema}`);
    db = createDb(scoped.toString());

    const all = await discoverMigrations(MIGRATIONS_DIR);
    const cutoff = all.findIndex((m) => m.version === "v3.6_0002__create_ontology_foundation");
    expect(cutoff).toBeGreaterThan(0);
    await sql`
      create table if not exists v3_schema_migrations (
        version varchar(64) primary key,
        checksum varchar(64) not null,
        applied_at timestamptz not null default now()
      )
    `.execute(db);
    for (const migration of all.slice(0, cutoff)) {
      const script = await readFile(migration.file, "utf8");
      await db.transaction().execute(async (trx) => {
        for (const statement of splitStatements(script)) {
          await sql.raw(statement).execute(trx);
        }
        await sql`
          insert into v3_schema_migrations (version, checksum)
          values (${migration.version}, ${migration.checksum})
        `.execute(trx);
      });
    }

    // Legacy rows in the pre-stage-0 shape.
    const suffix = randomBytes(4).toString("hex");
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${`org${suffix}`}, ${`org ${suffix}`}) returning id
    `.execute(db);
    const orgId = Number(org.rows[0]!.id);
    const namespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${`nsp${suffix}`}, ${orgId}, ${`ns ${suffix}`}) returning id
    `.execute(db);
    const namespaceId = Number(namespace.rows[0]!.id);
    const ontology = await sql<{ id: string }>`
      insert into ontologies (public_id, layer, org_id, name, version)
      values (${`ont${suffix}`}, 'customer', ${orgId}, 'legacy', 1) returning id
    `.execute(db);
    const ontologyId = Number(ontology.rows[0]!.id);
    const klass = await sql<{ id: string }>`
      insert into ontology_classes (ontology_id, name) values (${ontologyId}, 'Person') returning id
    `.execute(db);
    legacyClassId = Number(klass.rows[0]!.id);
    const property = await sql<{ id: string }>`
      insert into ontology_properties (class_id, name, type, required)
      values (${legacyClassId}, 'name', 'string', true) returning id
    `.execute(db);
    legacyPropertyId = Number(property.rows[0]!.id);
    const relationType = await sql<{ id: string }>`
      insert into ontology_relations (ontology_id, name) values (${ontologyId}, 'KNOWS') returning id
    `.execute(db);
    legacyRelationTypeId = Number(relationType.rows[0]!.id);
    await sql`insert into ontology_rules (ontology_id, expr) values (${ontologyId}, 'name != ''''')`.execute(db);

    const entity = (name: string, status: string, mergedInto: number | null) => sql<{ id: string }>`
      insert into entities (public_id, org_id, namespace_id, class_id, canonical_name, normalized_name, status, merged_into)
      values (${`ent${randomBytes(6).toString("hex")}`}, ${orgId}, ${namespaceId}, ${legacyClassId}, ${name}, ${name}, ${status}, ${mergedInto})
      returning id
    `.execute(db!);
    const live = await entity("Live", "published", null);
    liveEntityId = Number(live.rows[0]!.id);
    const merged = await entity("Merged", "published", liveEntityId);
    mergedEntityId = Number(merged.rows[0]!.id);
    const deprecated = await entity("Deprecated", "deprecated", null);
    deprecatedEntityId = Number(deprecated.rows[0]!.id);
    await sql`
      insert into relations (public_id, org_id, namespace_id, subject_id, relation_type_id, object_id, status)
      values (${`rel${randomBytes(6).toString("hex")}`}, ${orgId}, ${namespaceId}, ${liveEntityId}, ${legacyRelationTypeId}, ${deprecatedEntityId}, 'published')
    `.execute(db);
    const fact = await sql<{ id: string }>`
      insert into facts (public_id, org_id, namespace_id, subject_id, predicate, object_type, object_value, status)
      values (${`fct${randomBytes(6).toString("hex")}`}, ${orgId}, ${namespaceId}, ${liveEntityId}, 'name', 'string', 'Alice', 'published')
      returning id
    `.execute(db);
    factId = Number(fact.rows[0]!.id);

    await runMigrations(db, MIGRATIONS_DIR);
  }, 120_000);

  afterAll(async () => {
    if (db !== undefined) await destroyDb(db);
    if (url === undefined) return;
    const admin = createDb(url);
    await sql`drop schema ${sql.id(backfillSchema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("normalizes legacy entity statuses and backfills families and logical keys", async () => {
    const tdb = db!;
    const statuses = await sql<{ id: string; status: string; class_key: string | null }>`
      select id, status, class_key from entities where id in (${liveEntityId}, ${mergedEntityId}, ${deprecatedEntityId})
    `.execute(tdb);
    const byId = new Map(statuses.rows.map((row) => [Number(row.id), row]));
    expect(byId.get(liveEntityId)!.status).toBe("active");
    expect(byId.get(mergedEntityId)!.status).toBe("merged");
    expect(byId.get(deprecatedEntityId)!.status).toBe("deprecated");
    expect(byId.get(liveEntityId)!.class_key).toBe("person");

    const ontology = await sql<{ family_id: string | null; parent_family_id: string | null }>`
      select ontology_family_id as family_id, parent_family_id from ontologies where name = 'legacy'
    `.execute(tdb);
    expect(ontology.rows[0]!.family_id).not.toBeNull();
    expect(ontology.rows[0]!.parent_family_id).toBeNull();

    const keys = await sql<{ class_key: string | null; property_key: string | null; relation_key: string | null; expr_json: unknown }>`
      select c.class_key, p.property_key, r.relation_key, ru.expr_json
      from ontology_classes c
      join ontology_properties p on p.class_id = c.id
      join ontology_relations r on r.ontology_id = c.ontology_id
      join ontology_rules ru on ru.ontology_id = c.ontology_id
      where c.id = ${legacyClassId}
    `.execute(tdb);
    expect(keys.rows[0]).toMatchObject({ class_key: "person", property_key: "name", relation_key: "knows", expr_json: null });

    const relation = await sql<{ relation_key: string | null }>`
      select relation_key from relations where relation_type_id = ${legacyRelationTypeId}
    `.execute(tdb);
    expect(relation.rows[0]!.relation_key).toBe("knows");

    const fact = await sql<{ property_key: string | null; property_id: string | null }>`
      select property_key, property_id from facts where id = ${factId}
    `.execute(tdb);
    expect(fact.rows[0]!.property_key).toBe("name");
    expect(fact.rows[0]!.property_id).toBe(String(legacyPropertyId));

    // The merged invariant now guards legacy rows too.
    await expect(
      sql`update entities set merged_into = ${liveEntityId} where id = ${deprecatedEntityId}`.execute(tdb),
    ).rejects.toThrow();
  });
});
