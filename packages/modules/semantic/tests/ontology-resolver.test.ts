import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import type { Db } from "@corekg/framework";
import { AppError } from "@corekg/framework";
import {
  mergeOntologyLayers,
  type OntologyLayerDefinition,
  type OntologyItemSource,
} from "../src/domain/ontology-resolution.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { createNamespace, type NamespaceFixture } from "./support/fixtures.js";
import { describeDb, useTestDb } from "./support/db.js";

const suffix = () => randomBytes(6).toString("hex");

function source(layer: "platform" | "industry" | "customer", id: number): OntologyItemSource {
  return { layer, familyId: id * 100, ontologyVersionId: id, version: 1 };
}

/** platform -> industry -> customer layers used by the pure merge tests. */
function layers(): OntologyLayerDefinition[] {
  return [
    {
      source: source("platform", 1),
      classes: [
        {
          key: "person",
          name: "Person",
          description: "",
          properties: [
            { key: "name", name: "name", type: "string", required: false, enumValues: null, isIdentifier: false },
            { key: "status", name: "status", type: "string", required: false, enumValues: ["active", "inactive"], isIdentifier: false },
          ],
        },
      ],
      relations: [
        { key: "knows", name: "KNOWS", subjectClassKey: "person", objectClassKey: "person", matchWeight: 1, excludesMatching: false },
      ],
    },
    {
      source: source("industry", 2),
      classes: [
        {
          key: "person",
          name: "Person",
          description: "",
          properties: [
            { key: "name", name: "name", type: "string", required: true, enumValues: null, isIdentifier: false },
            { key: "status", name: "status", type: "string", required: false, enumValues: ["active"], isIdentifier: false },
          ],
        },
        {
          key: "bank",
          name: "Bank",
          description: "",
          properties: [
            { key: "name", name: "name", type: "string", required: true, enumValues: null, isIdentifier: false },
          ],
        },
      ],
      relations: [
        { key: "issues", name: "ISSUES", subjectClassKey: "bank", objectClassKey: "person", matchWeight: 1, excludesMatching: false },
      ],
    },
    {
      source: source("customer", 3),
      classes: [
        {
          key: "account",
          name: "Account",
          description: "",
          properties: [
            { key: "number", name: "number", type: "string", required: true, enumValues: null, isIdentifier: true },
          ],
        },
      ],
      relations: [],
    },
  ];
}

describe("mergeOntologyLayers (pure domain)", () => {
  it("merges three layers by logical key and tracks each item's source", () => {
    const view = mergeOntologyLayers(layers());
    const keys = view.classes.map((c) => c.key);
    expect(keys).toEqual(["account", "bank", "person"]);

    const person = view.classes.find((c) => c.key === "person")!;
    // industry tightened name to required and narrowed the status enum
    expect(person.properties.find((p) => p.key === "name")!.required).toBe(true);
    expect(person.properties.find((p) => p.key === "status")!.enumValues).toEqual(["active"]);
    expect(person.source.layer).toBe("industry");
    expect(person.inherited).toBe(true);

    const bank = view.classes.find((c) => c.key === "bank")!;
    expect(bank.source).toMatchObject({ layer: "industry", ontologyVersionId: 2 });
    expect(bank.inherited).toBe(true);

    const account = view.classes.find((c) => c.key === "account")!;
    expect(account.source.layer).toBe("customer");
    expect(account.inherited).toBe(false);

    expect(view.relations.map((r) => r.key)).toEqual(["issues", "knows"]);
    expect(view.members.map((m) => m.ontologyVersionId)).toEqual([1, 2, 3]);
    expect(view.schemaVersion).toBe(2);
  });

  it("rename only changes name; resolution by key still hits one item", () => {
    const ls = layers();
    ls[2]!.classes.push({
      key: "person",
      name: "Human",
      description: "",
      properties: [],
    });
    const view = mergeOntologyLayers(ls);
    const people = view.classes.filter((c) => c.key === "person");
    expect(people).toHaveLength(1);
    expect(people[0]!.name).toBe("Human");
    // inherited properties survive the rename
    expect(people[0]!.properties.find((p) => p.key === "name")!.required).toBe(true);
  });

  it("same name with different keys stays two distinct items", () => {
    const ls = layers();
    ls[2]!.classes.push({
      key: "financial_bank",
      name: "Bank",
      description: "",
      properties: [],
    });
    const view = mergeOntologyLayers(ls);
    const banks = view.classes.filter((c) => c.name === "Bank");
    expect(banks.map((c) => c.key).sort()).toEqual(["bank", "financial_bank"]);
  });

  it("allows tightening required and narrowing enum, and adding items", () => {
    const view = mergeOntologyLayers(layers());
    const person = view.classes.find((c) => c.key === "person")!;
    expect(person.properties.find((p) => p.key === "name")!.required).toBe(true);
    expect(person.properties.find((p) => p.key === "status")!.enumValues).toEqual(["active"]);
    expect(view.classes.some((c) => c.key === "account")).toBe(true);
  });

  it("rejects relaxing required", () => {
    const ls = layers();
    ls[2]!.classes.push({
      key: "person",
      name: "Person",
      description: "",
      properties: [
        { key: "name", name: "name", type: "string", required: false, enumValues: null, isIdentifier: false },
      ],
    });
    expect(() => mergeOntologyLayers(ls)).toThrow(AppError);
    try {
      mergeOntologyLayers(ls);
    } catch (error) {
      expect((error as AppError).code).toBe("ontology_conflict");
      expect((error as AppError).status).toBe(422);
    }
  });

  it("rejects expanding enum", () => {
    const ls = layers();
    ls[2]!.classes.push({
      key: "person",
      name: "Person",
      description: "",
      properties: [
        { key: "status", name: "status", type: "string", required: false, enumValues: ["active", "inactive", "closed"], isIdentifier: false },
      ],
    });
    expect(() => mergeOntologyLayers(ls)).toThrow(/enum/);
  });

  it("rejects dropping an inherited enum constraint", () => {
    const ls = layers();
    ls[2]!.classes.push({
      key: "person",
      name: "Person",
      description: "",
      properties: [
        { key: "status", name: "status", type: "string", required: false, enumValues: null, isIdentifier: false },
      ],
    });
    expect(() => mergeOntologyLayers(ls)).toThrow(/enum/);
  });

  it("rejects changing a property type", () => {
    const ls = layers();
    ls[2]!.classes.push({
      key: "person",
      name: "Person",
      description: "",
      properties: [
        { key: "name", name: "name", type: "number", required: true, enumValues: null, isIdentifier: false },
      ],
    });
    expect(() => mergeOntologyLayers(ls)).toThrow(/type/);
  });

  it("rejects deleting an inherited class, property or relation", () => {
    const base = layers();
    const withClassRemoval = [...base];
    withClassRemoval[2] = { ...base[2]!, removals: { classKeys: ["person"] } };
    expect(() => mergeOntologyLayers(withClassRemoval)).toThrow(/delete inherited class/);

    const withPropertyRemoval = [...base];
    withPropertyRemoval[2] = {
      ...base[2]!,
      removals: { properties: [{ classKey: "person", propertyKey: "name" }] },
    };
    expect(() => mergeOntologyLayers(withPropertyRemoval)).toThrow(/delete inherited property/);

    const withRelationRemoval = [...base];
    withRelationRemoval[2] = { ...base[2]!, removals: { relationKeys: ["knows"] } };
    expect(() => mergeOntologyLayers(withRelationRemoval)).toThrow(/delete inherited relation/);
  });

  it("rejects changing a relation's subject/object class", () => {
    const ls = layers();
    ls[2]!.relations.push({
      key: "knows",
      name: "KNOWS",
      subjectClassKey: "bank",
      objectClassKey: "person",
      matchWeight: 1,
      excludesMatching: false,
    });
    expect(() => mergeOntologyLayers(ls)).toThrow(/subject\/object/);
  });
});

interface GraphFixture extends NamespaceFixture {
  graphId: number;
}

async function graphFixture(db: Db): Promise<GraphFixture> {
  const f = await createNamespace(db);
  const local = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name, version)
    values (${`ont${suffix()}`}, 'customer', ${f.orgId}, ${`graph:${f.namespacePublicId}`}, 1)
    returning id
  `.execute(db);
  const graph = await sql<{ id: string }>`
    insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, created_by)
    values (${`gph${suffix()}`}, ${f.orgId}, ${f.namespaceId}, ${Number(local.rows[0]!.id)},
            ${`graph ${f.namespacePublicId}`}, ${f.userId})
    returning id
  `.execute(db);
  return { ...f, graphId: Number(graph.rows[0]!.id) };
}

async function insertFamily(
  db: Db,
  layer: "platform" | "industry" | "customer",
  orgId: number | null,
  name: string,
): Promise<number> {
  const result = await sql<{ id: string }>`
    insert into ontology_families (public_id, layer, org_id, name)
    values (${`fam${suffix()}`}, ${layer}, ${orgId}, ${name})
    returning id
  `.execute(db);
  return Number(result.rows[0]!.id);
}

/** Insert a draft version with its definitions, then publish it (immutable). */
async function insertPublishedVersion(
  db: Db,
  input: {
    familyId: number;
    layer: "platform" | "industry" | "customer";
    orgId: number | null;
    name: string;
    version: number;
    parentFamilyId: number | null;
    def: OntologyLayerDefinition;
  },
): Promise<number> {
  const result = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name, version, status, ontology_family_id, parent_family_id)
    values (${`ont${suffix()}`}, ${input.layer}, ${input.orgId}, ${input.name}, ${input.version},
            'draft', ${input.familyId}, ${input.parentFamilyId})
    returning id
  `.execute(db);
  const versionId = Number(result.rows[0]!.id);
  for (const cls of input.def.classes) {
    const classRow = await sql<{ id: string }>`
      insert into ontology_classes (ontology_id, name, description, class_key)
      values (${versionId}, ${cls.name}, ${cls.description}, ${cls.key})
      returning id
    `.execute(db);
    const classId = Number(classRow.rows[0]!.id);
    for (const prop of cls.properties) {
      await sql`
        insert into ontology_properties (class_id, name, property_key, type, required, enum_values, is_identifier)
        values (${classId}, ${prop.name}, ${prop.key}, ${prop.type}, ${prop.required},
                ${prop.enumValues === null ? null : JSON.stringify(prop.enumValues)}::jsonb, ${prop.isIdentifier})
      `.execute(db);
    }
  }
  for (const rel of input.def.relations) {
    const subject = rel.subjectClassKey === null ? null : await classIdByKey(db, versionId, rel.subjectClassKey);
    const object = rel.objectClassKey === null ? null : await classIdByKey(db, versionId, rel.objectClassKey);
    await sql`
      insert into ontology_relations (ontology_id, name, relation_key, subject_class_id, object_class_id, match_weight, excludes_matching)
      values (${versionId}, ${rel.name}, ${rel.key}, ${subject}, ${object}, ${rel.matchWeight}, ${rel.excludesMatching})
    `.execute(db);
  }
  await sql`update ontologies set status = 'published', published_at = now() where id = ${versionId}`.execute(db);
  return versionId;
}

async function classIdByKey(db: Db, versionId: number, key: string): Promise<number> {
  const result = await sql<{ id: string }>`
    select id from ontology_classes where ontology_id = ${versionId} and class_key = ${key}
  `.execute(db);
  return Number(result.rows[0]!.id);
}

interface ThreeLayer extends GraphFixture {
  platformFamily: number;
  industryFamily: number;
  customerFamily: number;
  platformVersion: number;
  industryVersion: number;
  customerVersion: number;
  eovId: number;
  contentHash: string;
}

/** Seed platform/industry/customer families + published versions, one bound EOV. */
async function seedThreeLayer(db: Db): Promise<ThreeLayer> {
  const f = await graphFixture(db);
  const defs = layers();
  const tag = suffix();
  const platformFamily = await insertFamily(db, "platform", null, `platform ${tag}`);
  const industryFamily = await insertFamily(db, "industry", null, `industry ${tag}`);
  const customerFamily = await insertFamily(db, "customer", f.orgId, `customer ${tag}`);

  const platformVersion = await insertPublishedVersion(db, {
    familyId: platformFamily, layer: "platform", orgId: null, name: `platform ${tag}`, version: 1,
    parentFamilyId: null, def: defs[0]!,
  });
  const industryVersion = await insertPublishedVersion(db, {
    familyId: industryFamily, layer: "industry", orgId: null, name: `industry ${tag}`, version: 1,
    parentFamilyId: platformFamily, def: defs[1]!,
  });
  const customerVersion = await insertPublishedVersion(db, {
    familyId: customerFamily, layer: "customer", orgId: f.orgId, name: `customer ${tag}`, version: 1,
    parentFamilyId: industryFamily, def: defs[2]!,
  });

  const resolvedView = mergeOntologyLayers([
    { ...defs[0]!, source: { layer: "platform", familyId: platformFamily, ontologyVersionId: platformVersion, version: 1 } },
    { ...defs[1]!, source: { layer: "industry", familyId: industryFamily, ontologyVersionId: industryVersion, version: 1 } },
    { ...defs[2]!, source: { layer: "customer", familyId: customerFamily, ontologyVersionId: customerVersion, version: 1 } },
  ]);
  const contentHash = `hash-${suffix()}`;
  const eov = await sql<{ id: string }>`
    insert into ontology_effective_versions (public_id, org_id, namespace_id, graph_id, content_hash, resolved_view, created_by)
    values (${`eov${suffix()}`}, ${f.orgId}, ${f.namespaceId}, ${f.graphId}, ${contentHash},
            ${JSON.stringify(resolvedView)}::jsonb, ${f.userId})
    returning id
  `.execute(db);
  const eovId = Number(eov.rows[0]!.id);
  for (const versionId of [platformVersion, industryVersion, customerVersion]) {
    await sql`
      insert into ontology_effective_version_members (effective_version_id, ontology_version_id)
      values (${eovId}, ${versionId})
    `.execute(db);
  }
  await sql`update knowledge_graphs set ontology_binding_id = ${eovId} where id = ${f.graphId}`.execute(db);
  return {
    ...f, platformFamily, industryFamily, customerFamily,
    platformVersion, industryVersion, customerVersion, eovId, contentHash,
  };
}

describeDb("OntologyResolver (Postgres EOV resolution)", () => {
  const getDb = useTestDb();

  it("resolves the bound effective ontology by logical key with provenance", async () => {
    const db = getDb();
    const t = await seedThreeLayer(db);
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));

    const effective = await resolver.resolveEffective(t.graphId);
    expect(effective.eovId).toBe(t.eovId);
    expect(effective.contentHash).toBe(t.contentHash);
    expect(effective.resolvedView.classes.map((c) => c.key)).toEqual(["account", "bank", "person"]);
    expect(effective.resolvedView.members.map((m) => m.ontologyVersionId).sort((a, b) => a - b))
      .toEqual([t.platformVersion, t.industryVersion, t.customerVersion].sort((a, b) => a - b));

    const person = await resolver.resolveClass({ graphId: t.graphId, classKey: "person" });
    expect(person?.name).toBe("Person");
    expect(person?.properties.find((p) => p.key === "name")?.required).toBe(true);
    expect(person?.source.layer).toBe("industry");
    expect(person?.inherited).toBe(true);

    const name = await resolver.resolveProperty({ graphId: t.graphId, classKey: "person", propertyKey: "name" });
    expect(name?.type).toBe("string");
    const issues = await resolver.resolveRelation({ graphId: t.graphId, relationKey: "issues" });
    expect(issues?.subjectClassKey).toBe("bank");

    expect(await resolver.resolveClass({ graphId: t.graphId, classKey: "missing" })).toBeUndefined();
  });

  it("validates class values against the resolved definition", async () => {
    const db = getDb();
    const t = await seedThreeLayer(db);
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));

    expect(await resolver.validateClassValue({ graphId: t.graphId, classKey: "person", properties: { name: "Alice", status: "active" } }))
      .toEqual({ ok: true, errors: [] });
    expect(await resolver.validateClassValue({ graphId: t.graphId, classKey: "person", properties: {} }))
      .toEqual({ ok: false, errors: [{ code: "missing_required", field: "name" }] });
    const badType = await resolver.validateClassValue({ graphId: t.graphId, classKey: "person", properties: { name: 1 } });
    expect(badType.errors).toContainEqual({ code: "type_mismatch", field: "name" });
    const badEnum = await resolver.validateClassValue({ graphId: t.graphId, classKey: "person", properties: { name: "Alice", status: "inactive" } });
    expect(badEnum.errors).toContainEqual({ code: "type_mismatch", field: "status" });
    const unknown = await resolver.validateClassValue({ graphId: t.graphId, classKey: "person", properties: { name: "Alice", shoe: 1 } });
    expect(unknown.errors).toContainEqual({ code: "unknown_property", field: "shoe" });
    expect(await resolver.validateClassValue({ graphId: t.graphId, classKey: "missing", properties: {} }))
      .toEqual({ ok: false, errors: [{ code: "unknown_class", field: "class" }] });
  });

  it("parent publishing a new version does not change the bound graph's resolution", async () => {
    const db = getDb();
    const t = await seedThreeLayer(db);
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));
    const before = await resolver.resolveEffective(t.graphId);

    // Publish a new platform version with different content (archive the old first).
    const newDef: OntologyLayerDefinition = {
      source: { layer: "platform", familyId: t.platformFamily, ontologyVersionId: 0, version: 2 },
      classes: [{ key: "person", name: "Human", description: "", properties: [] }],
      relations: [],
    };
    await sql`update ontologies set status = 'archived' where id = ${t.platformVersion}`.execute(db);
    await insertPublishedVersion(db, {
      familyId: t.platformFamily, layer: "platform", orgId: null, name: `platform v2 ${suffix()}`, version: 2,
      parentFamilyId: null, def: newDef,
    });

    const after = await resolver.resolveEffective(t.graphId);
    expect(after.contentHash).toBe(before.contentHash);
    expect(after.resolvedView.classes).toEqual(before.resolvedView.classes);
    const person = await resolver.resolveClass({ graphId: t.graphId, classKey: "person" });
    expect(person?.name).toBe("Person");
  });

  it("reads archived member versions when resolving a historical EOV", async () => {
    const db = getDb();
    const t = await seedThreeLayer(db);
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));

    await sql`update ontologies set status = 'archived' where id = ${t.industryVersion}`.execute(db);

    const effective = await resolver.resolveEffective(t.graphId);
    expect(effective.resolvedView.members.some((m) => m.ontologyVersionId === t.industryVersion)).toBe(true);
    const person = await resolver.resolveClass({ graphId: t.graphId, eovId: t.eovId, classKey: "person" });
    expect(person?.properties.find((p) => p.key === "name")?.required).toBe(true);
    expect(person?.source.ontologyVersionId).toBe(t.industryVersion);
  });

  it("explicit eovId resolves a historical EOV distinct from the current binding", async () => {
    const db = getDb();
    const t = await seedThreeLayer(db);
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));

    // A second EOV with a different snapshot, then rebind the graph to it.
    const altView = mergeOntologyLayers([layers()[0]!]);
    const altHash = `hash-${suffix()}`;
    const alt = await sql<{ id: string }>`
      insert into ontology_effective_versions (public_id, org_id, namespace_id, graph_id, content_hash, resolved_view, created_by)
      values (${`eov${suffix()}`}, ${t.orgId}, ${t.namespaceId}, ${t.graphId}, ${altHash},
              ${JSON.stringify(altView)}::jsonb, ${t.userId})
      returning id
    `.execute(db);
    const altId = Number(alt.rows[0]!.id);
    await sql`
      insert into ontology_effective_version_members (effective_version_id, ontology_version_id)
      values (${altId}, ${t.platformVersion})
    `.execute(db);
    await sql`update knowledge_graphs set ontology_binding_id = ${altId} where id = ${t.graphId}`.execute(db);

    // Current binding now only has the platform layer.
    const current = await resolver.resolveClass({ graphId: t.graphId, classKey: "person" });
    expect(current?.properties.find((p) => p.key === "name")?.required).toBe(false);
    expect(await resolver.resolveClass({ graphId: t.graphId, classKey: "bank" })).toBeUndefined();
    // Historical EOV still resolves the full three-layer view.
    const historical = await resolver.resolveClass({ graphId: t.graphId, eovId: t.eovId, classKey: "bank" });
    expect(historical?.name).toBe("Bank");
  });

  it("fails closed when the graph has no binding or the EOV is missing", async () => {
    const db = getDb();
    const t = await seedThreeLayer(db);
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));
    await sql`update knowledge_graphs set ontology_binding_id = null where id = ${t.graphId}`.execute(db);
    await expect(resolver.resolveEffective(t.graphId)).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(resolver.resolveClass({ graphId: t.graphId, eovId: 999999999, classKey: "person" }))
      .rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("rejects an explicit eovId that belongs to another graph", async () => {
    const db = getDb();
    const t = await seedThreeLayer(db);
    const other = await graphFixture(db);
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));
    await expect(resolver.resolveClass({ graphId: other.graphId, eovId: t.eovId, classKey: "person" }))
      .rejects.toMatchObject({ code: "not_found", status: 404 });
    // Current-binding and same-graph historical paths stay unaffected.
    expect((await resolver.resolveEffective(t.graphId)).eovId).toBe(t.eovId);
    expect((await resolver.resolveClass({ graphId: t.graphId, eovId: t.eovId, classKey: "person" }))?.name)
      .toBe("Person");
  });

  it("keeps the snapshot's immutable member order instead of re-reading the member table", async () => {
    const db = getDb();
    const t = await seedThreeLayer(db);
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));
    const snapshot = (await resolver.resolveEffective(t.graphId)).resolvedView;
    // A snapshot whose member order differs from the SQL layer/version order.
    const reordered = { ...snapshot, members: [...snapshot.members].reverse() };
    const alt = await sql<{ id: string }>`
      insert into ontology_effective_versions (public_id, org_id, namespace_id, graph_id, content_hash, resolved_view, created_by)
      values (${`eov${suffix()}`}, ${t.orgId}, ${t.namespaceId}, ${t.graphId}, ${`hash-${suffix()}`},
              ${JSON.stringify(reordered)}::jsonb, ${t.userId})
      returning id
    `.execute(db);
    const altId = Number(alt.rows[0]!.id);
    for (const member of reordered.members) {
      await sql`
        insert into ontology_effective_version_members (effective_version_id, ontology_version_id)
        values (${altId}, ${member.ontologyVersionId})
      `.execute(db);
    }
    await sql`update knowledge_graphs set ontology_binding_id = ${altId} where id = ${t.graphId}`.execute(db);
    const effective = await resolver.resolveEffective(t.graphId);
    expect(effective.resolvedView.members).toEqual(reordered.members);
  });

  it("fails cleanly on a legacy or malformed resolved_view", async () => {
    const db = getDb();
    const t = await seedThreeLayer(db);
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));
    const badViews = [
      "{}",
      '{"schemaVersion":0,"classes":[],"relations":[],"members":[]}',
      '{"schemaVersion":1,"relations":[],"members":[]}',
    ];
    for (const view of badViews) {
      const alt = await sql<{ id: string }>`
        insert into ontology_effective_versions (public_id, org_id, namespace_id, graph_id, content_hash, resolved_view, created_by)
        values (${`eov${suffix()}`}, ${t.orgId}, ${t.namespaceId}, ${t.graphId}, ${`hash-${suffix()}`},
                ${view}::jsonb, ${t.userId})
        returning id
      `.execute(db);
      await sql`update knowledge_graphs set ontology_binding_id = ${Number(alt.rows[0]!.id)} where id = ${t.graphId}`.execute(db);
      await expect(resolver.resolveEffective(t.graphId))
        .rejects.toMatchObject({ code: "internal_error", status: 500 });
    }
  });
});
