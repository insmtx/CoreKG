import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import type { Db } from "@corekg/framework";
import { describeDb, useTestDb } from "./support/db.js";

const pid = (prefix: string): string =>
  `${prefix}${randomUUID().replaceAll("-", "").slice(0, 8)}`;

interface Fixture {
  orgId: string;
  userId: string;
  namespaceId: string;
  classId: string;
}

async function fixture(db: Db): Promise<Fixture> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
  const org = await sql<{ id: string }>`
    insert into organizations (public_id, name)
    values (${pid("org")}, ${`org ${suffix}`}) returning id
  `.execute(db);
  const orgId = org.rows[0]!.id;
  const user = await sql<{ id: string }>`
    insert into users (public_id, org_id, email)
    values (${pid("usr")}, ${orgId}, ${`${suffix}@example.test`}) returning id
  `.execute(db);
  const workspace = await sql<{ id: string }>`
    insert into knowledge_workspaces (public_id, org_id, name)
    values (${pid("ws")}, ${orgId}, ${`ws ${suffix}`}) returning id
  `.execute(db);
  const space = await sql<{ id: string }>`
    insert into knowledge_spaces (public_id, org_id, workspace_id, name)
    values (${pid("sp")}, ${orgId}, ${workspace.rows[0]!.id}, ${`space ${suffix}`}) returning id
  `.execute(db);
  const ontologyClass = await sql<{ id: string }>`
    select c.id
    from ontology_classes c
    join ontologies o on o.id = c.ontology_id
    where o.layer = 'platform' and o.name = 'core' and o.version = 1 and c.name = 'Person'
  `.execute(db);
  return {
    orgId,
    userId: user.rows[0]!.id,
    namespaceId: space.rows[0]!.id,
    classId: ontologyClass.rows[0]!.id,
  };
}

async function entity(db: Db, f: Fixture, name: string): Promise<string> {
  const result = await sql<{ id: string }>`
    insert into entities (public_id, org_id, space_id, namespace_id, class_id, canonical_name, normalized_name)
    values (${pid("ent")}, ${f.orgId}, ${f.namespaceId}, ${f.namespaceId}, ${f.classId}, ${name}, ${name.toLowerCase()})
    returning id
  `.execute(db);
  return result.rows[0]!.id;
}

describeDb("v3.1_0001 semantic migration", () => {
  const getDb = useTestDb();

  it("is recorded and seeds the platform ontology", async () => {
    const db = getDb();
    const applied = await sql<{ version: string }>`
      select version from v3_schema_migrations where version = 'v3.1_0001__create_semantic'
    `.execute(db);
    expect(applied.rows).toHaveLength(1);

    const ontology = await sql<{ id: string }>`
      select id from ontologies where layer = 'platform' and name = 'core' and version = 1
    `.execute(db);
    expect(ontology.rows).toHaveLength(1);
    const ontologyId = ontology.rows[0]!.id;

    const classes = await sql<{ name: string }>`
      select name from ontology_classes where ontology_id = ${ontologyId} order by name
    `.execute(db);
    expect(classes.rows.map((row) => row.name)).toEqual([
      "Event",
      "Location",
      "Organization",
      "Person",
      "Product",
    ]);

    const relations = await sql<{ name: string }>`
      select name from ontology_relations where ontology_id = ${ontologyId}
    `.execute(db);
    expect(relations.rows).toHaveLength(5);

    const requiredNames = await sql<{ count: string }>`
      select count(*)::text as count
      from ontology_properties p
      join ontology_classes c on c.id = p.class_id
      where c.ontology_id = ${ontologyId} and p.name = 'name' and p.required
    `.execute(db);
    expect(requiredNames.rows[0]!.count).toBe("3");
  });

  it("accepts one typed value per fact and rejects two", async () => {
    const db = getDb();
    const f = await fixture(db);
    const subject = await entity(db, f, "Alex");
    const fact = await sql<{ id: string }>`
      insert into facts (public_id, org_id, space_id, namespace_id, subject_id, predicate, object_type, object_value, created_by)
      values (${pid("fct")}, ${f.orgId}, ${f.namespaceId}, ${f.namespaceId}, ${subject}, 'age', 'number', '42', ${f.userId})
      returning id
    `.execute(db);
    const factId = fact.rows[0]!.id;

    await sql`
      insert into fact_values (fact_id, value_type, number_value) values (${factId}, 'number', 42)
    `.execute(db);

    const other = await sql<{ id: string }>`
      insert into facts (public_id, org_id, space_id, namespace_id, subject_id, predicate, object_type, object_value)
      values (${pid("fct")}, ${f.orgId}, ${f.namespaceId}, ${f.namespaceId}, ${subject}, 'nickname', 'string', 'Al')
      returning id
    `.execute(db);

    await expect(
      sql`
        insert into fact_values (fact_id, value_type, text_value, number_value)
        values (${other.rows[0]!.id}, 'string', 'Al', 1)
      `.execute(db),
    ).rejects.toThrow();
  });

  it("lets a merged entity's name be reused", async () => {
    const db = getDb();
    const f = await fixture(db);
    const base = await entity(db, f, "alice");

    await expect(entity(db, f, "alice")).rejects.toThrow();

    const bob = await entity(db, f, "bob");
    await sql`update entities set merged_into = ${base} where id = ${bob}`.execute(db);

    await expect(entity(db, f, "bob")).resolves.toEqual(expect.any(String));
  });
});
