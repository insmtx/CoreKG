import { createHash, randomBytes } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import {
  AppError,
  createServer,
  PostgresOutboxWriter,
  withTransaction,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import {
  mergeOntologyLayers,
  type OntologyItemSource,
  type OntologyLayerDefinition,
} from "../src/domain/ontology-resolution.js";
import { EovBackfillService } from "../src/application/eov-backfill.js";
import { EovBindingService } from "../src/application/eov-binding-service.js";
import { EntityOperationService } from "../src/application/entity-operation-service.js";
import { EntityService } from "../src/application/entity-service.js";
import { EventService } from "../src/application/event-service.js";
import { FactService } from "../src/application/fact-service.js";
import { GraphImportService } from "../src/application/graph-import-service.js";
import { GraphOntologyService } from "../src/application/graph-ontology-service.js";
import { GraphService } from "../src/application/graph-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { OntologyService } from "../src/application/ontology-service.js";
import { RelationService } from "../src/application/relation-service.js";
import { ResolutionService } from "../src/application/resolution-service.js";
import type { GraphScope, GraphTransactions } from "../src/application/graph-ports.js";
import {
  PostgresResolutionRepository,
  PostgresResolutionTransactions,
} from "../src/infrastructure/postgres-resolution.repository.js";
import { PostgresEntityOperationTransactions } from "../src/infrastructure/postgres-entity-operation.repository.js";
import {
  PostgresEntityRepository,
  PostgresEntityTransactions,
} from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresEovBindingRepository } from "../src/infrastructure/postgres-eov-binding.repository.js";
import { PostgresEventRepository } from "../src/infrastructure/postgres-event.repository.js";
import { PostgresFactRepository } from "../src/infrastructure/postgres-fact.repository.js";
import { PostgresGraphQueryRepository } from "../src/infrastructure/postgres-graph-query.repository.js";
import { PostgresKnowledgeTransactions } from "../src/infrastructure/postgres-knowledge.transactions.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { PostgresRelationRepository, PostgresRelationTransactions } from "../src/infrastructure/postgres-relation.repository.js";
import { createNamespace, type NamespaceFixture } from "./support/fixtures.js";
import { createSemanticModule } from "../src/module.js";
import { fakeAuthority } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";

const suffix = () => randomBytes(6).toString("hex");

function source(layer: "platform" | "industry" | "customer", id: number): OntologyItemSource {
  return { layer, familyId: id * 100, ontologyVersionId: id, version: 1 };
}

/** platform -> industry -> customer layers (same shape as the resolver suite). */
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

interface GraphFixture extends NamespaceFixture {
  graphId: number;
  graphPublicId: string;
  localOntologyId: number;
}

async function graphFixture(db: Db): Promise<GraphFixture> {
  const f = await createNamespace(db);
  const local = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name, version)
    values (${`ont${suffix()}`}, 'customer', ${f.orgId}, ${`graph:${f.namespacePublicId}`}, 1)
    returning id
  `.execute(db);
  const localOntologyId = Number(local.rows[0]!.id);
  const graph = await sql<{ id: string; public_id: string }>`
    insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, created_by)
    values (${`gph${suffix()}`}, ${f.orgId}, ${f.namespaceId}, ${localOntologyId},
            ${`graph ${f.namespacePublicId}`}, ${f.userId})
    returning id, public_id
  `.execute(db);
  return { ...f, graphId: Number(graph.rows[0]!.id), graphPublicId: graph.rows[0]!.public_id, localOntologyId };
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
    /** classKey -> parentKey links applied while the version is still a draft. */
    parents?: Record<string, string>;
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
  for (const [childKey, parentKey] of Object.entries(input.parents ?? {})) {
    await sql`
      update ontology_classes set parent_id = (
        select id from ontology_classes where ontology_id = ${versionId} and class_key = ${parentKey}
      )
      where ontology_id = ${versionId} and class_key = ${childKey}
    `.execute(db);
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

/** Real transaction scope, wired exactly like the semantic module. */
function realTransactions(db: Db, outbox: OutboxWriter): GraphTransactions {
  return {
    run: (fn) =>
      withTransaction(db, (trx) =>
        fn({
          graphs: new PostgresGraphRepository(trx),
          ontologies: new PostgresOntologyRepository(trx),
          entities: new PostgresEntityRepository(trx),
          relations: new PostgresRelationRepository(trx),
          binding: new PostgresEovBindingRepository(trx, outbox),
        } satisfies GraphScope),
      ),
  };
}

interface BoundGraph extends GraphFixture {
  platformFamily: number;
  industryFamily: number;
  customerFamily: number;
  platformVersion: number;
  industryVersion: number;
  customerVersion: number;
  transactions: GraphTransactions;
  binding: EovBindingService;
  outbox: OutboxWriter;
  eovId: number;
  eovPublicId: string;
  contentHash: string;
}

/** Graph + three published member versions + one initial EOV bound via the writer. */
async function seedBoundGraph(db: Db): Promise<BoundGraph> {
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
  await sql`
    update ontologies set parent_family_id = ${customerFamily} where id = ${f.localOntologyId}
  `.execute(db);

  const outbox = new PostgresOutboxWriter();
  const transactions = realTransactions(db, outbox);
  const binding = new EovBindingService(transactions);
  const result = await withTransaction(db, async (trx) => {
    const repo = new PostgresEovBindingRepository(trx, outbox);
    const graph = await repo.loadGraph(f.graphId);
    return repo.rebind(graph!, "initial", f.userId);
  });
  return {
    ...f, platformFamily, industryFamily, customerFamily,
    platformVersion, industryVersion, customerVersion,
    transactions, binding, outbox,
    eovId: result.eovId, eovPublicId: result.eovPublicId, contentHash: "",
  };
}

/** The canonical view the writer must produce for the seeded three-layer graph. */
function expectedInitialView(t: BoundGraph) {
  const defs = layers();
  const view = mergeOntologyLayers([
    { ...defs[0]!, source: { layer: "platform", familyId: t.platformFamily, ontologyVersionId: t.platformVersion, version: 1 } },
    { ...defs[1]!, source: { layer: "industry", familyId: t.industryFamily, ontologyVersionId: t.industryVersion, version: 1 } },
    { ...defs[2]!, source: { layer: "customer", familyId: t.customerFamily, ontologyVersionId: t.customerVersion, version: 1 } },
    { source: { layer: "customer", familyId: null, ontologyVersionId: t.localOntologyId, version: 1 }, classes: [], relations: [] },
  ]);
  // The graph-local layer is materialized into definitions, never member rows.
  view.members = view.members.slice(0, 3);
  const contentHash = createHash("sha256").update(JSON.stringify(view)).digest("hex");
  return { view, contentHash };
}

async function eovRow(db: Db, eovId: number) {
  const result = await sql<{ public_id: string; content_hash: string; resolved_view: unknown }>`
    select public_id, content_hash, resolved_view from ontology_effective_versions where id = ${eovId}
  `.execute(db);
  return result.rows[0]!;
}

async function bindingEvents(db: Db, graphId: number) {
  const result = await sql<{
    id: string;
    from_effective_version_id: string | null;
    to_effective_version_id: string;
    change_kind: string;
    actor_id: string | null;
    impact: unknown;
  }>`
    select id, from_effective_version_id, to_effective_version_id, change_kind, actor_id, impact
    from graph_ontology_binding_events where graph_id = ${graphId} order by id
  `.execute(db);
  return result.rows;
}

async function outboxEvents(db: Db, graphId: number) {
  const result = await sql<{ payload: Record<string, unknown> }>`
    select payload from outbox_events
    where event_type = 'ontology.updated' and payload->>'graph_id' = ${String(graphId)}
    order by id
  `.execute(db);
  return result.rows.map((row) => row.payload);
}

/** Publish a new industry version, archiving the old one (lifecycle only). */
async function publishIndustryV2(db: Db, t: BoundGraph, def: OntologyLayerDefinition): Promise<number> {
  await sql`update ontologies set status = 'archived' where id = ${t.industryVersion}`.execute(db);
  return insertPublishedVersion(db, {
    familyId: t.industryFamily, layer: "industry", orgId: null, name: `industry v2 ${suffix()}`,
    version: 2, parentFamilyId: t.platformFamily, def,
  });
}

/** Industry v2 that removes bank/issues and tightens person (breaking). */
function breakingIndustryV2(): OntologyLayerDefinition {
  return {
    source: source("industry", 2),
    classes: [
      {
        key: "person",
        name: "Person",
        description: "",
        properties: [
          { key: "name", name: "name", type: "string", required: true, enumValues: null, isIdentifier: false },
          { key: "status", name: "State", type: "string", required: false, enumValues: ["active"], isIdentifier: false },
          { key: "email", name: "email", type: "string", required: true, enumValues: null, isIdentifier: false },
        ],
      },
    ],
    relations: [],
  };
}

/** Industry v2 that only adds a class (non-breaking). */
function additiveIndustryV2(): OntologyLayerDefinition {
  const def = layers()[1]!;
  return {
    ...def,
    classes: [
      ...def.classes,
      { key: "broker", name: "Broker", description: "", properties: [] },
    ],
  };
}

function writeServices(db: Db) {
  const ontologyRepository = new PostgresOntologyRepository(db);
  const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));
  const ontology = new OntologyService(ontologyRepository, resolver, new PostgresGraphRepository(db));
  const entityRepository = new PostgresEntityRepository(db);
  const authority = fakeAuthority();
  const entities = new EntityService(entityRepository, ontology, authority, new PostgresEntityTransactions(db));
  const relations = new RelationService(new PostgresRelationRepository(db), entityRepository, ontology, authority, new PostgresRelationTransactions(db));
  const knowledgeTransactions = new PostgresKnowledgeTransactions(db, new PostgresOutboxWriter());
  const queryRepository = new PostgresGraphQueryRepository(db);
  const facts = new FactService(
    new PostgresFactRepository(db),
    entityRepository,
    ontology,
    authority,
    knowledgeTransactions,
    queryRepository,
  );
  const events = new EventService(
    new PostgresEventRepository(db),
    entityRepository,
    ontology,
    authority,
    knowledgeTransactions,
    queryRepository,
  );
  return { ontology, entities, relations, facts, events, entityRepository };
}

/** Seed one bank entity, two person entities, an ISSUES relation, a fact and an event. */
async function seedKnowledge(db: Db, t: BoundGraph) {
  const { entities, relations, facts, events } = writeServices(db);
  const bank = await entities.create({
    orgId: t.orgId, namespaceId: t.namespaceId, class: "Bank", name: "Acme Bank",
    properties: { name: "Acme Bank" }, createdBy: t.userId, status: "published",
  });
  const alice = await entities.create({
    orgId: t.orgId, namespaceId: t.namespaceId, class: "Person", name: "Alice",
    properties: { name: "Alice" }, createdBy: t.userId, status: "published",
  });
  const bob = await entities.create({
    orgId: t.orgId, namespaceId: t.namespaceId, class: "Person", name: "Bob",
    properties: { name: "Bob" }, createdBy: t.userId, status: "published",
  });
  const relation = await relations.create({
    orgId: t.orgId, namespaceId: t.namespaceId, subjectId: bank.id, objectId: alice.id,
    relationType: "ISSUES", createdBy: t.userId, status: "published",
  });
  const now = new Date("2026-01-01T00:00:00Z");
  await facts.create({
    orgId: t.orgId, namespaceId: t.namespaceId, subjectId: alice.id, predicate: "status",
    value: { type: "string", value: "active" },
    validFrom: now, validTo: null, createdBy: t.userId,
  });
  await events.create({
    orgId: t.orgId, namespaceId: t.namespaceId, eventType: "meeting", subjectId: alice.id,
    occurredAt: now, createdBy: t.userId,
  });
  return { bank, alice, bob, relation };
}

describeDb("EOV binding (generation, upgrade, rollback)", () => {
  const getDb = useTestDb();

  it("initial binding locks published members and hashes the canonical view", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const expected = expectedInitialView(t);

    await expect(t.binding.current(t.graphId)).resolves.toBe(t.eovId);
    const row = await eovRow(db, t.eovId);
    expect(row.content_hash).toBe(expected.contentHash);
    expect(row.resolved_view).toEqual(expected.view);

    const members = await sql<{ ontology_version_id: string }>`
      select ontology_version_id from ontology_effective_version_members
      where effective_version_id = ${t.eovId} order by ontology_version_id
    `.execute(db);
    expect(members.rows.map((m) => Number(m.ontology_version_id))).toEqual(
      [t.platformVersion, t.industryVersion, t.customerVersion].sort((a, b) => a - b),
    );

    const events = await bindingEvents(db, t.graphId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      from_effective_version_id: null,
      to_effective_version_id: String(t.eovId),
      change_kind: "initial",
      actor_id: String(t.userId),
    });

    const outbox = await outboxEvents(db, t.graphId);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      graph_id: String(t.graphId),
      effective_ontology_version_id: String(t.eovId),
      change_kind: "initial",
      content_hash: expected.contentHash,
    });
  });

  it("local Tag writes bump a local_change EOV in the same transaction", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const before = await eovRow(db, t.eovId);
    const ontology = new GraphOntologyService(t.transactions);
    await ontology.createTag({
      orgId: t.orgId, graphPublicId: t.graphPublicId,
      name: "Project", description: "", properties: [{ name: "title", type: "string", required: true }],
      actorId: t.userId,
    });

    const current = await t.binding.current(t.graphId);
    expect(current).not.toBe(t.eovId);
    const events = await bindingEvents(db, t.graphId);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      from_effective_version_id: String(t.eovId),
      to_effective_version_id: String(current),
      change_kind: "local_change",
      actor_id: String(t.userId),
    });
    // The old EOV row is immutable history.
    const after = await eovRow(db, t.eovId);
    expect(after.content_hash).toBe(before.content_hash);
    expect(after.resolved_view).toEqual(before.resolved_view);

    const view = (await eovRow(db, current)).resolved_view as { classes: Array<{ key: string; inherited: boolean }> };
    const project = view.classes.find((c) => c.key === "project");
    expect(project?.inherited).toBe(false);
    expect((await outboxEvents(db, t.graphId)).map((p) => p["change_kind"])).toEqual(["initial", "local_change"]);
  });

  it("parent publish does not change the current binding; preview offers the candidate", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const v2 = await publishIndustryV2(db, t, additiveIndustryV2());

    await expect(t.binding.current(t.graphId)).resolves.toBe(t.eovId);
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));
    await expect(resolver.resolveClass({ graphId: t.graphId, classKey: "bank" })).resolves.toBeDefined();

    const preview = await t.binding.previewUpgrade(t.graphId);
    expect(preview.upgradeAvailable).toBe(true);
    expect(preview.currentHash).toBe((await eovRow(db, t.eovId)).content_hash);
    expect(preview.candidateHash).not.toBe(preview.currentHash);
    expect(preview.members).toContainEqual({ layer: "industry", version: 2, ontologyPublicId: (await ontologyPublicId(db, v2)) });
    expect(preview.blocked).toBe(false);
    expect(preview.blockers).toEqual([]);
  });

  it("preview reports affected objects and blockers for a breaking candidate", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const seeded = await seedKnowledge(db, t);
    await publishIndustryV2(db, t, breakingIndustryV2());

    const preview = await t.binding.previewUpgrade(t.graphId);
    expect(preview.upgradeAvailable).toBe(true);
    expect(preview.blocked).toBe(true);
    expect(preview.affected.entityCount).toBe(3);
    expect(preview.affected.relationCount).toBe(1);
    expect(preview.affected.factCount).toBe(1);
    expect(preview.affected.eventCount).toBe(1);
    expect(preview.affected.samples.entities).toContain(seeded.bank.publicId);

    const removedClass = preview.blockers.find((b) => b.kind === "removed_class");
    expect(removedClass).toMatchObject({ key: "bank", count: 1, sample: [seeded.bank.publicId] });
    const removedRelation = preview.blockers.find((b) => b.kind === "removed_relation");
    expect(removedRelation).toMatchObject({ key: "issues", count: 1, sample: [seeded.relation.publicId] });
    const missingRequired = preview.blockers.find((b) => b.kind === "missing_required");
    expect(missingRequired).toMatchObject({ key: "person.email", count: 2 });
    expect(missingRequired?.sample.sort()).toEqual([seeded.alice.publicId, seeded.bob.publicId].sort());
  });

  it("accept with blockers returns 409 + impact and changes nothing", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    await seedKnowledge(db, t);
    await publishIndustryV2(db, t, breakingIndustryV2());
    const eventsBefore = await bindingEvents(db, t.graphId);
    const outboxBefore = await outboxEvents(db, t.graphId);

    await expect(t.binding.acceptUpgrade({ graphId: t.graphId, actorId: t.userId })).rejects.toMatchObject({
      code: "ontology_upgrade_blocked",
      status: 409,
    });
    try {
      await t.binding.acceptUpgrade({ graphId: t.graphId, actorId: t.userId });
    } catch (error) {
      const impact = (error as AppError).details?.["impact"] as { blockers: unknown[] };
      expect(impact.blockers).toHaveLength(3);
    }
    await expect(t.binding.current(t.graphId)).resolves.toBe(t.eovId);
    expect(await bindingEvents(db, t.graphId)).toEqual(eventsBefore);
    expect(await outboxEvents(db, t.graphId)).toEqual(outboxBefore);
  });

  it("accept creates an upgrade EOV; historical objects and EOV rows stay unchanged", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const { alice } = await seedKnowledge(db, t);
    await publishIndustryV2(db, t, additiveIndustryV2());
    const before = await eovRow(db, t.eovId);

    const result = await t.binding.acceptUpgrade({ graphId: t.graphId, actorId: t.userId });
    expect(result.eovId).not.toBe(t.eovId);
    await expect(t.binding.current(t.graphId)).resolves.toBe(result.eovId);

    const events = await bindingEvents(db, t.graphId);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      from_effective_version_id: String(t.eovId),
      to_effective_version_id: String(result.eovId),
      change_kind: "upgrade",
      actor_id: String(t.userId),
    });
    expect(events[1]!.impact).not.toBeNull();
    expect((await eovRow(db, t.eovId)).content_hash).toBe(before.content_hash);
    expect((await eovRow(db, t.eovId)).resolved_view).toEqual(before.resolved_view);
    expect((await outboxEvents(db, t.graphId)).map((p) => p["change_kind"])).toEqual(["initial", "upgrade"]);

    // Upgrade never rewrites the EOV stamped on historical knowledge.
    const stamped = await sql<{ effective_ontology_version_id: string }>`
      select effective_ontology_version_id from entities where id = ${alice.id}
    `.execute(db);
    expect(Number(stamped.rows[0]!.effective_ontology_version_id)).toBe(t.eovId);
  });

  it("rollback re-points the binding at a historical EOV without rewriting history", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    await publishIndustryV2(db, t, additiveIndustryV2());
    const upgraded = await t.binding.acceptUpgrade({ graphId: t.graphId, actorId: t.userId });
    const upgradedRow = await eovRow(db, upgraded.eovId);
    const eventsBefore = await bindingEvents(db, t.graphId);

    const result = await t.binding.rollback({
      graphId: t.graphId, targetEovPublicId: t.eovPublicId, actorId: t.userId,
    });
    expect(result.eovId).toBe(t.eovId);
    await expect(t.binding.current(t.graphId)).resolves.toBe(t.eovId);

    const events = await bindingEvents(db, t.graphId);
    expect(events).toHaveLength(3);
    expect(events[2]).toMatchObject({
      from_effective_version_id: String(upgraded.eovId),
      to_effective_version_id: String(t.eovId),
      change_kind: "rollback",
      actor_id: String(t.userId),
    });
    expect(events[2]!.impact).toMatchObject({
      affected: { entityCount: 0, relationCount: 0, factCount: 0, eventCount: 0 },
      blockers: [],
    });
    // The upgraded EOV and its upgrade event are preserved untouched.
    const after = await eovRow(db, upgraded.eovId);
    expect(after.content_hash).toBe(upgradedRow.content_hash);
    expect(after.resolved_view).toEqual(upgradedRow.resolved_view);
    expect(events.slice(0, 2)).toEqual(eventsBefore);
    expect((await outboxEvents(db, t.graphId)).map((p) => p["change_kind"])).toEqual(["initial", "upgrade", "rollback"]);

    // The bound view is the historical snapshot again (no broker class).
    const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));
    await expect(resolver.resolveClass({ graphId: t.graphId, classKey: "broker" })).resolves.toBeUndefined();
    await expect(resolver.resolveClass({ graphId: t.graphId, classKey: "bank" })).resolves.toBeDefined();
  });

  it("rollback rejects cross-graph, unknown and never-bound targets", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const other = await seedBoundGraph(db);

    // Cross-graph EOV is indistinguishable from a missing one (no existence leak).
    await expect(
      t.binding.rollback({ graphId: t.graphId, targetEovPublicId: other.eovPublicId, actorId: t.userId }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(
      t.binding.rollback({ graphId: t.graphId, targetEovPublicId: "eovdoesnotexist", actorId: t.userId }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });

    // An EOV of this graph that was never bound is not a valid rollback target.
    const initial = await eovRow(db, t.eovId);
    const stray = await sql<{ public_id: string }>`
      insert into ontology_effective_versions (public_id, org_id, namespace_id, graph_id, content_hash, resolved_view, created_by)
      values (${`eov${suffix()}`}, ${t.orgId}, ${t.namespaceId}, ${t.graphId}, ${initial.content_hash},
              ${JSON.stringify(initial.resolved_view)}::jsonb, ${t.userId})
      returning public_id
    `.execute(db);
    await expect(
      t.binding.rollback({ graphId: t.graphId, targetEovPublicId: stray.rows[0]!.public_id, actorId: t.userId }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
    await expect(t.binding.current(t.graphId)).resolves.toBe(t.eovId);
  });

  it("missing graphs and bindings fail closed with 404", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const missing = 999999999;
    await expect(t.binding.current(missing)).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(t.binding.previewUpgrade(missing)).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(t.binding.acceptUpgrade({ graphId: missing, actorId: t.userId })).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(
      t.binding.rollback({ graphId: missing, targetEovPublicId: t.eovPublicId, actorId: t.userId }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });

    // A graph without a binding has no current EOV and cannot accept upgrades.
    const bare = await graphFixture(db);
    await expect(t.binding.current(bare.graphId)).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(t.binding.acceptUpgrade({ graphId: bare.graphId, actorId: t.userId })).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("entity/relation writes resolve via the bound EOV and stamp it", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const { entities, relations } = writeServices(db);

    // Bank lives only in the industry member version, never in the local ontology.
    const bank = await entities.create({
      orgId: t.orgId, namespaceId: t.namespaceId, class: "Bank", name: "Acme Bank",
      properties: { name: "Acme Bank" }, createdBy: t.userId, status: "published",
    });
    const bankRow = await sql<{ class_id: string; class_key: string; effective_ontology_version_id: string }>`
      select class_id, class_key, effective_ontology_version_id from entities where id = ${bank.id}
    `.execute(db);
    expect(Number(bankRow.rows[0]!.class_id)).toBe(await classIdByKey(db, t.industryVersion, "bank"));
    expect(bankRow.rows[0]!.class_key).toBe("bank");
    expect(Number(bankRow.rows[0]!.effective_ontology_version_id)).toBe(t.eovId);

    const alice = await entities.create({
      orgId: t.orgId, namespaceId: t.namespaceId, class: "Person", name: "Alice",
      properties: { name: "Alice" }, createdBy: t.userId, status: "published",
    });
    const relation = await relations.create({
      orgId: t.orgId, namespaceId: t.namespaceId, subjectId: bank.id, objectId: alice.id,
      relationType: "ISSUES", createdBy: t.userId, status: "published",
    });
    const relationRow = await sql<{ relation_key: string; effective_ontology_version_id: string }>`
      select relation_key, effective_ontology_version_id from relations where id = ${relation.id}
    `.execute(db);
    expect(relationRow.rows[0]!.relation_key).toBe("issues");
    expect(Number(relationRow.rows[0]!.effective_ontology_version_id)).toBe(t.eovId);

    // Property validation runs against the bound EOV (name is required on Person).
    await expect(
      entities.create({ orgId: t.orgId, namespaceId: t.namespaceId, class: "Person", name: "NoName", createdBy: t.userId }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    await expect(
      entities.create({ orgId: t.orgId, namespaceId: t.namespaceId, class: "Ghost", name: "X", createdBy: t.userId }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    await expect(
      entities.update({ orgId: t.orgId, namespaceId: t.namespaceId, publicId: alice.publicId, properties: { bogus: 1 } }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    const updated = await entities.update({
      orgId: t.orgId, namespaceId: t.namespaceId, publicId: alice.publicId, properties: { name: "Alicia" },
    });
    expect(updated.properties).toEqual({ name: "Alicia" });

    // Publishing a new parent version without accept must not change resolution:
    // writes still resolve against the locked EOV (old industry row ids).
    await publishIndustryV2(db, t, additiveIndustryV2());
    const stillBound = await entities.create({
      orgId: t.orgId, namespaceId: t.namespaceId, class: "Bank", name: "Second Bank",
      properties: { name: "Second Bank" }, createdBy: t.userId, status: "published",
    });
    const stillRow = await sql<{ class_id: string; effective_ontology_version_id: string }>`
      select class_id, effective_ontology_version_id from entities where id = ${stillBound.id}
    `.execute(db);
    expect(Number(stillRow.rows[0]!.class_id)).toBe(await classIdByKey(db, t.industryVersion, "bank"));
    expect(Number(stillRow.rows[0]!.effective_ontology_version_id)).toBe(t.eovId);
  });

  it("graph creation binds an initial EOV in the same transaction", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const outbox = new PostgresOutboxWriter();
    const transactions = realTransactions(db, outbox);
    const graphs = new GraphService(new PostgresGraphRepository(db), transactions);
    const graph = await graphs.create({
      orgId: f.orgId, namespaceId: f.namespaceId, namespacePublicId: f.namespacePublicId,
      name: `graph ${suffix()}`, description: "", createdBy: f.userId,
      template: { tags: [{ name: "Person", properties: [{ name: "name", type: "string", required: true }] }], edges: [] },
    });

    const binding = new EovBindingService(transactions);
    const eovId = await binding.current(graph.id);
    const events = await bindingEvents(db, graph.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ change_kind: "initial", to_effective_version_id: String(eovId) });
    const view = (await eovRow(db, eovId)).resolved_view as {
      classes: Array<{ key: string; source: { ontologyVersionId: number } }>;
      members: unknown[];
    };
    expect(view.members).toEqual([]);
    expect(view.classes.find((c) => c.key === "person")?.source.ontologyVersionId).toBe(graph.ontologyId);
    expect(await outboxEvents(db, graph.id)).toHaveLength(1);

    // A local edge is a local_change bump on top of the initial EOV.
    const ontology = new GraphOntologyService(transactions);
    await ontology.createEdge({
      orgId: f.orgId, graphPublicId: graph.publicId, name: "KNOWS",
      subjectTagId: null, objectTagId: null, actorId: f.userId,
    });
    const events2 = await bindingEvents(db, graph.id);
    expect(events2).toHaveLength(2);
    expect(events2[1]).toMatchObject({ change_kind: "local_change", from_effective_version_id: String(eovId) });
  });

  it("accept rejects a stale candidateHash and a no-op upgrade", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    await expect(
      t.binding.acceptUpgrade({ graphId: t.graphId, actorId: t.userId, candidateHash: "stale-hash" }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
    await expect(
      t.binding.acceptUpgrade({ graphId: t.graphId, actorId: t.userId }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
    expect(await bindingEvents(db, t.graphId)).toHaveLength(1);
  });

  it("concurrent accepts serialize on the graph row lock: exactly one wins", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    await publishIndustryV2(db, t, additiveIndustryV2());

    const results = await Promise.allSettled([
      t.binding.acceptUpgrade({ graphId: t.graphId, actorId: t.userId }),
      t.binding.acceptUpgrade({ graphId: t.graphId, actorId: t.userId }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    // No forked history: initial + exactly one upgrade event.
    const events = await bindingEvents(db, t.graphId);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ change_kind: "upgrade", from_effective_version_id: String(t.eovId) });
  });

  it("fails closed when a chain family has no published version", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    // Archive the industry version without publishing a successor.
    await sql`update ontologies set status = 'archived' where id = ${t.industryVersion}`.execute(db);
    await expect(t.binding.previewUpgrade(t.graphId)).rejects.toMatchObject({
      code: "ontology_not_published",
      status: 409,
    });
    await expect(
      t.binding.acceptUpgrade({ graphId: t.graphId, actorId: t.userId }),
    ).rejects.toMatchObject({ code: "ontology_not_published", status: 409 });
    await expect(t.binding.current(t.graphId)).resolves.toBe(t.eovId);
  });

  it("fails closed on a cyclic family chain", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const famA = await insertFamily(db, "industry", null, `cycle a ${suffix()}`);
    const famB = await insertFamily(db, "customer", f.orgId, `cycle b ${suffix()}`);
    const empty = (layer: "industry" | "customer", id: number): OntologyLayerDefinition => ({
      source: source(layer, id), classes: [], relations: [],
    });
    await insertPublishedVersion(db, {
      familyId: famA, layer: "industry", orgId: null, name: `cycle a ${suffix()}`, version: 1,
      parentFamilyId: famB, def: empty("industry", 91),
    });
    await insertPublishedVersion(db, {
      familyId: famB, layer: "customer", orgId: f.orgId, name: `cycle b ${suffix()}`, version: 1,
      parentFamilyId: famA, def: empty("customer", 92),
    });
    await sql`update ontologies set parent_family_id = ${famA} where id = ${f.localOntologyId}`.execute(db);

    const outbox = new PostgresOutboxWriter();
    await expect(
      withTransaction(db, async (trx) => {
        const repo = new PostgresEovBindingRepository(trx, outbox);
        return repo.rebind((await repo.loadGraph(f.graphId))!, "initial", f.userId);
      }),
    ).rejects.toMatchObject({ code: "ontology_conflict", status: 422 });
    expect(await bindingEvents(db, f.graphId)).toHaveLength(0);
  });

  it("subclass semantics survive binding, writes and upgrade snapshots", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const tag = suffix();
    const platformFamily = await insertFamily(db, "platform", null, `platform ${tag}`);
    const personProps = [
      { key: "name", name: "name", type: "string" as const, required: true, enumValues: null, isIdentifier: false },
    ];
    const def: OntologyLayerDefinition = {
      source: source("platform", 1),
      classes: [
        { key: "person", name: "Person", description: "", properties: personProps },
        { key: "employee", name: "Employee", description: "", parentKey: "person", properties: [
          { key: "employee_id", name: "employee_id", type: "string", required: true, enumValues: null, isIdentifier: false },
        ] },
      ],
      relations: [
        { key: "knows", name: "KNOWS", subjectClassKey: "person", objectClassKey: "person", matchWeight: 1, excludesMatching: false },
      ],
    };
    const v1 = await insertPublishedVersion(db, {
      familyId: platformFamily, layer: "platform", orgId: null, name: `platform ${tag}`, version: 1,
      parentFamilyId: null, def, parents: { employee: "person" },
    });
    await sql`update ontologies set parent_family_id = ${platformFamily} where id = ${f.localOntologyId}`.execute(db);
    const outbox = new PostgresOutboxWriter();
    const transactions = realTransactions(db, outbox);
    const eovId = await withTransaction(db, async (trx) => {
      const repo = new PostgresEovBindingRepository(trx, outbox);
      return (await repo.rebind((await repo.loadGraph(f.graphId))!, "initial", f.userId)).eovId;
    });

    // The snapshot carries the parent link by logical key.
    const view = (await eovRow(db, eovId)).resolved_view as { classes: Array<{ key: string; parentKey: string | null }> };
    expect(view.classes.find((c) => c.key === "employee")?.parentKey).toBe("person");

    const { entities, relations } = writeServices(db);
    const base = { orgId: f.orgId, namespaceId: f.namespaceId, createdBy: f.userId, status: "published" as const };
    // Inherited required property is accepted and enforced.
    const eve = await entities.create({ ...base, class: "Employee", name: "Eve", properties: { name: "Eve", employee_id: "e1" } });
    await expect(
      entities.create({ ...base, class: "Employee", name: "NoName", properties: { employee_id: "e2" } }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    const alice = await entities.create({ ...base, class: "Person", name: "Alice", properties: { name: "Alice" } });
    // A relation declared on the ancestor accepts a descendant endpoint.
    const relation = await relations.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: eve.id, objectId: alice.id,
      relationType: "KNOWS", createdBy: f.userId, status: "published",
    });
    expect(relation.relationTypeName).toBe("KNOWS");

    // Upgrade keeps the parent link in the new snapshot.
    const v2def: OntologyLayerDefinition = {
      ...def,
      classes: def.classes.map((c) =>
        c.key === "employee"
          ? { ...c, properties: [...c.properties, { key: "badge", name: "badge", type: "string", required: false, enumValues: null, isIdentifier: false }] }
          : c,
      ),
    };
    await sql`update ontologies set status = 'archived' where id = ${v1}`.execute(db);
    await insertPublishedVersion(db, {
      familyId: platformFamily, layer: "platform", orgId: null, name: `platform v2 ${tag}`, version: 2,
      parentFamilyId: null, def: v2def, parents: { employee: "person" },
    });
    const binding = new EovBindingService(transactions);
    const upgraded = await binding.acceptUpgrade({ graphId: f.graphId, actorId: f.userId });
    const upgradedView = (await eovRow(db, upgraded.eovId)).resolved_view as typeof view;
    expect(upgradedView.classes.find((c) => c.key === "employee")?.parentKey).toBe("person");
  });

  it("facts and events stamp the bound EOV; facts resolve their predicate property", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const { entities, facts, events } = writeServices(db);
    const alice = await entities.create({
      orgId: t.orgId, namespaceId: t.namespaceId, class: "Person", name: "Alice",
      properties: { name: "Alice" }, createdBy: t.userId, status: "published",
    });

    const fact = await facts.create({
      orgId: t.orgId, namespaceId: t.namespaceId, subjectId: alice.id, predicate: "status",
      value: { type: "string", value: "active" }, createdBy: t.userId,
    });
    const factRow = await sql<{ effective_ontology_version_id: string; property_key: string; property_id: string }>`
      select effective_ontology_version_id, property_key, property_id from facts where id = ${fact.id}
    `.execute(db);
    expect(Number(factRow.rows[0]!.effective_ontology_version_id)).toBe(t.eovId);
    expect(factRow.rows[0]!.property_key).toBe("status");
    const personClassId = await classIdByKey(db, t.industryVersion, "person");
    const propertyId = await sql<{ id: string }>`
      select id from ontology_properties where class_id = ${personClassId} and property_key = 'status'
    `.execute(db);
    expect(Number(factRow.rows[0]!.property_id)).toBe(Number(propertyId.rows[0]!.id));

    const event = await events.create({
      orgId: t.orgId, namespaceId: t.namespaceId, eventType: "meeting", subjectId: alice.id,
      occurredAt: new Date("2026-01-01T00:00:00Z"), createdBy: t.userId,
    });
    const eventRow = await sql<{ effective_ontology_version_id: string }>`
      select effective_ontology_version_id from events where id = ${event.id}
    `.execute(db);
    expect(Number(eventRow.rows[0]!.effective_ontology_version_id)).toBe(t.eovId);

    // Unresolvable predicate and wrong value type fail closed (spec §6.3).
    await expect(
      facts.create({
        orgId: t.orgId, namespaceId: t.namespaceId, subjectId: alice.id, predicate: "shoe_size",
        value: { type: "number", value: 42 }, createdBy: t.userId,
      }),
    ).rejects.toMatchObject({ code: "unknown_predicate", status: 422 });
    await expect(
      facts.create({
        orgId: t.orgId, namespaceId: t.namespaceId, subjectId: alice.id, predicate: "status",
        value: { type: "number", value: 1 }, createdBy: t.userId,
      }),
    ).rejects.toMatchObject({ code: "type_mismatch", status: 422 });
  });

  it("fact/event writes fail closed on a graph without a binding", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const classRow = await sql<{ id: string }>`
      insert into ontology_classes (ontology_id, name, class_key)
      values (${f.localOntologyId}, 'Person', 'person') returning id
    `.execute(db);
    const entityRow = await sql<{ id: string }>`
      insert into entities (public_id, org_id, namespace_id, class_id, canonical_name, normalized_name, created_by, status)
      values (${`ent${suffix()}`}, ${f.orgId}, ${f.namespaceId}, ${Number(classRow.rows[0]!.id)}, 'Alice', 'alice', ${f.userId}, 'published')
      returning id
    `.execute(db);
    const { facts, events } = writeServices(db);
    const subjectId = Number(entityRow.rows[0]!.id);
    await expect(
      facts.create({
        orgId: f.orgId, namespaceId: f.namespaceId, subjectId, predicate: "name",
        value: { type: "string", value: "x" }, createdBy: f.userId,
      }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(
      events.create({
        orgId: f.orgId, namespaceId: f.namespaceId, eventType: "meeting", subjectId,
        occurredAt: new Date(), createdBy: f.userId,
      }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("import shares bound-EOV validation: missing required fails, valid import succeeds", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const seeded = await seedKnowledge(db, t);
    const imports = new GraphImportService({
      transactions: t.transactions,
      gateway: { chat: async () => ({ content: "[]" }) },
    });
    const base = { orgId: t.orgId, graphPublicId: t.graphPublicId, actorId: t.userId };

    // A new Bank entity cannot be created without its required name property.
    await expect(
      imports.bulkCreate({
        ...base,
        items: [{ subject: "New Bank", subject_class: "Bank", relation: "ISSUES", object: "Alice", object_class: "Person" }],
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400, message: "graph_import_missing_required" });

    // Both endpoints already exist: the relation is created under the bound EOV.
    const result = await imports.bulkCreate({
      ...base,
      items: [{ subject: "Acme Bank", subject_class: "Bank", relation: "ISSUES", object: "Bob", object_class: "Person" }],
    });
    expect(result.created).toBe(1);
    const relationRow = await sql<{ effective_ontology_version_id: string }>`
      select effective_ontology_version_id from relations
      where namespace_id = ${t.namespaceId} and subject_id = ${seeded.bank.id} and object_id = ${seeded.bob.id}
    `.execute(db);
    expect(Number(relationRow.rows[0]!.effective_ontology_version_id)).toBe(t.eovId);

    // Unknown classes still fail loudly.
    await expect(
      imports.bulkCreate({
        ...base,
        items: [{ subject: "X", subject_class: "Ghost", relation: "ISSUES", object: "Alice", object_class: "Person" }],
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });

  it("split validates siblings against the bound EOV and carries source properties", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const { ontology, entities } = writeServices(db);
    const resolutions = new ResolutionService(
      new PostgresResolutionRepository(db),
      new PostgresResolutionTransactions(db),
      new EntityOperationService(new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter()), ontology),
      fakeAuthority(),
    );
    const alice = await entities.create({
      orgId: t.orgId, namespaceId: t.namespaceId, class: "Person", name: "Alice",
      properties: { name: "Alice" }, createdBy: t.userId, status: "published",
    });
    await resolutions.split({
      orgId: t.orgId, sourcePublicId: alice.publicId, names: ["Alicia"], actorId: t.userId, reason: "split",
    });
    const sibling = await sql<{ properties: Record<string, unknown>; effective_ontology_version_id: string }>`
      select properties, effective_ontology_version_id from entities
      where namespace_id = ${t.namespaceId} and normalized_name = 'alicia'
    `.execute(db);
    expect(sibling.rows[0]!.properties).toEqual({ name: "Alice" });
    expect(Number(sibling.rows[0]!.effective_ontology_version_id)).toBe(t.eovId);

    // A source missing a required property cannot produce valid siblings.
    await sql`update entities set properties = '{}'::jsonb where id = ${alice.id}`.execute(db);
    await expect(
      resolutions.split({
        orgId: t.orgId, sourcePublicId: alice.publicId, names: ["Alice II"], actorId: t.userId, reason: "split",
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });

  it("backfill binds legacy graphs through the real writer, idempotently and concurrently", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    await sql`
      insert into ontology_classes (ontology_id, name, class_key)
      values (${f.localOntologyId}, 'Person', 'person')
    `.execute(db);
    const classRow = await sql<{ id: string }>`
      select id from ontology_classes where ontology_id = ${f.localOntologyId} and class_key = 'person'
    `.execute(db);
    await sql`
      insert into ontology_properties (class_id, name, property_key, type, required)
      values (${Number(classRow.rows[0]!.id)}, 'name', 'name', 'string', true)
    `.execute(db);

    const outbox = new PostgresOutboxWriter();
    const backfill = new EovBackfillService(realTransactions(db, outbox));
    const first = await backfill.backfillUnbound();
    expect(first.bound).toBeGreaterThanOrEqual(1);
    // Earlier tests may leave unbound graphs (incl. a broken chain); this
    // graph must bind cleanly.
    expect(first.failed.map((entry) => entry.graphId)).not.toContain(f.graphId);
    const eovId = await new EovBindingService(realTransactions(db, outbox)).current(f.graphId);
    const events = await bindingEvents(db, f.graphId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ change_kind: "initial", to_effective_version_id: String(eovId) });

    // Knowledge writes succeed on the backfilled graph.
    const { entities } = writeServices(db);
    const alice = await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice",
      properties: { name: "Alice" }, createdBy: f.userId, status: "published",
    });
    const stamped = await sql<{ effective_ontology_version_id: string }>`
      select effective_ontology_version_id from entities where id = ${alice.id}
    `.execute(db);
    expect(Number(stamped.rows[0]!.effective_ontology_version_id)).toBe(eovId);

    // Re-running changes nothing; concurrent startups bind each graph once.
    const again = await backfill.backfillUnbound();
    expect(again.bound).toBe(0);
    const legacy = await graphFixture(db);
    const [a, b] = await Promise.all([backfill.backfillUnbound(), backfill.backfillUnbound()]);
    expect(a.bound + b.bound).toBe(1);
    expect(await bindingEvents(db, legacy.graphId)).toHaveLength(1);
    expect(await bindingEvents(db, f.graphId)).toHaveLength(1);
  });

  it("backfill isolates a broken chain: the graph fails, the pass continues", async () => {
    const db = getDb();
    const broken = await graphFixture(db);
    const family = await insertFamily(db, "industry", null, `draft only ${suffix()}`);
    await sql`
      insert into ontologies (public_id, layer, name, version, status, ontology_family_id, parent_family_id)
      values (${`ont${suffix()}`}, 'industry', 'draft only', 1, 'draft', ${family}, null)
    `.execute(db);
    await sql`update ontologies set parent_family_id = ${family} where id = ${broken.localOntologyId}`.execute(db);
    const healthy = await graphFixture(db);

    const backfill = new EovBackfillService(realTransactions(db, new PostgresOutboxWriter()));
    const result = await backfill.backfillUnbound();
    expect(result.failed).toContainEqual({
      graphId: broken.graphId,
      message: expect.stringContaining("published") as unknown as string,
    });
    expect(result.bound).toBeGreaterThanOrEqual(1);
    await expect(new EovBindingService(realTransactions(db, new PostgresOutboxWriter())).current(healthy.graphId)).resolves.toBeGreaterThan(0);
    await expect(new EovBindingService(realTransactions(db, new PostgresOutboxWriter())).current(broken.graphId)).rejects.toMatchObject({ status: 404 });
  });

  it("semantic module onInit backfills legacy graphs before listen", async () => {
    const db = getDb();
    const f = await graphFixture(db);
    const config = { service: "semantic-test", host: "127.0.0.1", port: 0, env: "test" as const, logLevel: "silent" as const };
    const app = createServer(config);
    const caller = { orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0, kind: "user" as const };
    const module = createSemanticModule({
      authenticator: () => ({ authenticate: async () => undefined, principalOf: () => caller }),
      namespaceDirectory: () => ({ resolve: async (_orgId, ids) => ids.map(() => f.namespaceId) }),
      authorizer: () => ({ require: async () => undefined }),
      readableNamespaces: () => ({ readNamespaceIds: async () => [f.namespaceId] }),
      graphReadAuthority: () => fakeAuthority(),
      gateway: () => ({ chat: async () => ({ content: "[]" }) }),
    });
    const context = { config, logger: app.log, db };
    module.register?.(app, context);
    await module.onInit?.(context);
    await app.close();

    const events = await bindingEvents(db, f.graphId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ change_kind: "initial" });
  });
});

async function ontologyPublicId(db: Db, versionId: number): Promise<string> {
  const result = await sql<{ public_id: string }>`
    select public_id from ontologies where id = ${versionId}
  `.execute(db);
  return result.rows[0]!.public_id;
}
