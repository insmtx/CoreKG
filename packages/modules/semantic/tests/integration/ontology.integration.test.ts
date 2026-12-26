import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import type { Db } from "@corekg/framework";
import { OntologyResolver } from "../../src/application/ontology-resolver.js";
import { OntologyService } from "../../src/application/ontology-service.js";
import { PostgresGraphRepository } from "../../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../../src/infrastructure/postgres-ontology-resolver.js";
import { createBoundGraph, platformCoreFamily } from "../support/fixtures.js";
import { describeDb, useTestDb } from "../support/db.js";

const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

function service(db: Db): OntologyService {
  return new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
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

/** A published customer version re-declaring Person, chained under the platform. */
async function customerPersonVersion(db: Db, orgId: number): Promise<{ familyId: number; classId: number }> {
  const family = await sql<{ id: string }>`
    insert into ontology_families (public_id, layer, org_id, name)
    values (${id()}, 'customer', ${orgId}, ${`acme-${randomUUID().slice(0, 6)}`})
    returning id
  `.execute(db);
  const familyId = Number(family.rows[0]!.id);
  const version = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name, version, status, ontology_family_id, parent_family_id)
    values (${id()}, 'customer', ${orgId}, 'acme person', 1, 'draft', ${familyId}, ${await platformCoreFamily(db)})
    returning id
  `.execute(db);
  const versionId = Number(version.rows[0]!.id);
  const cls = await sql<{ id: string }>`
    insert into ontology_classes (ontology_id, name, class_key)
    values (${versionId}, 'Person', 'person')
    returning id
  `.execute(db);
  await sql`update ontologies set status = 'published', published_at = now() where id = ${versionId}`.execute(db);
  return { familyId, classId: Number(cls.rows[0]!.id) };
}

describeDb("ontology visibility", () => {
  const getDb = useTestDb();

  it("exposes the platform ontology through every org's bound graph", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const ontology = service(db);

    const ref = await ontology.resolveClass(f.namespaceId, { name: "Person" });
    expect(ref).toEqual({
      classId: await platformClass(db, "Person"),
      classKey: "person",
      eovId: f.eovId,
    });
    await expect(
      ontology.validateEntity({ namespaceId: f.namespaceId, classKey: "person", properties: { name: "Alice" } }),
    ).resolves.toEqual({ ok: true, errors: [] });
  });

  it("prefers a customer class over the platform class and hides it from other orgs", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const customer = await customerPersonVersion(db, f.orgId);
    const bound = await createBoundGraph(db, { parentFamilyId: customer.familyId });
    const other = await createBoundGraph(db);
    const ontology = service(db);

    await expect(ontology.resolveClass(bound.namespaceId, { name: "Person" })).resolves.toMatchObject({
      classId: customer.classId,
      classKey: "person",
    });
    await expect(ontology.resolveClass(other.namespaceId, { name: "Person" })).resolves.toMatchObject({
      classId: await platformClass(db, "Person"),
    });
  });

  it("validates relation endpoints by logical key", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const ontology = service(db);

    const ref = await ontology.resolveRelationType(f.namespaceId, { name: "EMPLOYED_BY" });
    expect(ref).toMatchObject({ relationKey: "employed_by", subjectClassKey: "person", objectClassKey: "organization" });
    await expect(
      ontology.validateRelation({
        namespaceId: f.namespaceId,
        relationKey: "employed_by",
        subjectClassKey: "person",
        objectClassKey: "organization",
      }),
    ).resolves.toEqual({ ok: true, errors: [] });
    const mismatch = await ontology.validateRelation({
      namespaceId: f.namespaceId,
      relationKey: "employed_by",
      subjectClassKey: "product",
      objectClassKey: "organization",
    });
    expect(mismatch.errors).toEqual([{ code: "class_mismatch", field: "subject" }]);
  });

  it("reports missing required properties and unknown fact predicates", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const ontology = service(db);

    const entity = await ontology.validateEntity({ namespaceId: f.namespaceId, classKey: "person", properties: {} });
    expect(entity.errors).toContainEqual({ code: "missing_required", field: "name" });

    const fact = await ontology.validateFact({
      namespaceId: f.namespaceId,
      subjectClassKey: "person",
      predicate: "shoe_size",
      value: { type: "number", value: 42 },
    });
    expect(fact.errors).toEqual([{ code: "unknown_property", field: "predicate" }]);
  });
});
