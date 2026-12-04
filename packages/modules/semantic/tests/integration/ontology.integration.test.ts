import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import type { Db } from "@corekg/framework";
import { OntologyService } from "../../src/application/ontology-service.js";
import { PostgresOntologyRepository } from "../../src/infrastructure/postgres-ontology.repository.js";
import { createOrg } from "../support/fixtures.js";
import { describeDb, useTestDb } from "../support/db.js";

const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

async function insertOntology(db: Db, orgId: number, name: string): Promise<number> {
  const result = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name, version)
    values (${id()}, 'customer', ${orgId}, ${name}, 1)
    returning id
  `.execute(db);
  return Number(result.rows[0]!.id);
}

async function insertClass(
  db: Db,
  ontologyId: number,
  name: string,
  parentId: number | null,
): Promise<number> {
  const result = await sql<{ id: string }>`
    insert into ontology_classes (ontology_id, name, parent_id)
    values (${ontologyId}, ${name}, ${parentId})
    returning id
  `.execute(db);
  return Number(result.rows[0]!.id);
}

async function platformClass(db: Db, name: string): Promise<number> {
  const result = await sql<{ id: string }>`
    select c.id
    from ontology_classes c
    join ontologies o on o.id = c.ontology_id
    where o.layer = 'platform' and o.name = 'core' and o.version = 1 and c.name = ${name}
  `.execute(db);
  return Number(result.rows[0]!.id);
}

describeDb("ontology visibility", () => {
  const getDb = useTestDb();

  it("exposes the platform ontology to every org", async () => {
    const db = getDb();
    const orgId = await createOrg(db);
    const ontology = new OntologyService(new PostgresOntologyRepository(db));

    const classId = await ontology.resolveClass(orgId, "Person");
    expect(classId).toBe(await platformClass(db, "Person"));
    await expect(
      ontology.validateEntity({ orgId, classId: classId!, properties: { name: "Alice" } }),
    ).resolves.toEqual({ ok: true, errors: [] });
  });

  it("prefers a customer class over the platform class and hides it from other orgs", async () => {
    const db = getDb();
    const orgId = await createOrg(db);
    const otherOrgId = await createOrg(db);
    const ontologyId = await insertOntology(db, orgId, `acme-${randomUUID().slice(0, 6)}`);
    const customerPerson = await insertClass(db, ontologyId, "Person", null);
    const ontology = new OntologyService(new PostgresOntologyRepository(db));

    await expect(ontology.resolveClass(orgId, "Person")).resolves.toBe(customerPerson);
    await expect(ontology.resolveClass(otherOrgId, "Person")).resolves.toBe(
      await platformClass(db, "Person"),
    );
  });

  it("accepts a subclass where the customer relation declares the parent", async () => {
    const db = getDb();
    const orgId = await createOrg(db);
    const ontologyId = await insertOntology(db, orgId, `acme-${randomUUID().slice(0, 6)}`);
    const customerPerson = await insertClass(db, ontologyId, "Person", null);
    const contractor = await insertClass(db, ontologyId, "Contractor", customerPerson);
    const organization = await platformClass(db, "Organization");
    const relation = await sql<{ id: string }>`
      insert into ontology_relations (ontology_id, name, subject_class_id, object_class_id)
      values (${ontologyId}, 'EMPLOYED_BY', ${customerPerson}, ${organization})
      returning id
    `.execute(db);
    const ontology = new OntologyService(new PostgresOntologyRepository(db));

    await expect(
      ontology.validateRelation({
        orgId,
        relationTypeId: Number(relation.rows[0]!.id),
        subjectClassId: contractor,
        objectClassId: organization,
      }),
    ).resolves.toEqual({ ok: true, errors: [] });
  });

  it("reports missing required properties and unknown fact predicates", async () => {
    const db = getDb();
    const orgId = await createOrg(db);
    const ontology = new OntologyService(new PostgresOntologyRepository(db));
    const person = await platformClass(db, "Person");

    const entity = await ontology.validateEntity({ orgId, classId: person, properties: {} });
    expect(entity.errors).toContainEqual({ code: "missing_required", field: "name" });

    const fact = await ontology.validateFact({
      orgId,
      subjectClassId: person,
      predicate: "shoe_size",
      value: { type: "number", value: 42 },
    });
    expect(fact.errors).toEqual([{ code: "unknown_property", field: "predicate" }]);
  });
});
