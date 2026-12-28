import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import {
  AppError,
  PostgresOutboxWriter,
  withTransaction,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { OntologyLayerDefinition } from "../src/domain/ontology-resolution.js";
import { EovBindingService } from "../src/application/eov-binding-service.js";
import { EntityService } from "../src/application/entity-service.js";
import { EventService } from "../src/application/event-service.js";
import { FactService } from "../src/application/fact-service.js";
import { GraphOntologyService } from "../src/application/graph-ontology-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { OntologyService } from "../src/application/ontology-service.js";
import { RelationService } from "../src/application/relation-service.js";
import type { GraphScope, GraphTransactions } from "../src/application/graph-ports.js";
import { PostgresEntityRepository, PostgresEntityTransactions } from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresEovBindingRepository } from "../src/infrastructure/postgres-eov-binding.repository.js";
import { PostgresEventRepository } from "../src/infrastructure/postgres-event.repository.js";
import { PostgresFactRepository } from "../src/infrastructure/postgres-fact.repository.js";
import { PostgresGraphQueryRepository } from "../src/infrastructure/postgres-graph-query.repository.js";
import { PostgresKnowledgeTransactions } from "../src/infrastructure/postgres-knowledge.transactions.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { PostgresRelationRepository, PostgresRelationTransactions } from "../src/infrastructure/postgres-relation.repository.js";
import { createNamespace } from "./support/fixtures.js";
import { fakeAuthority } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";

const suffix = () => randomBytes(6).toString("hex");

/**
 * Task 2.2 wire contract against real PostgreSQL: the ontology-view read model
 * (provenance, history, graph-local null family), preview read-only guarantee,
 * blocked accept impact, and accept -> rollback view/history retention.
 * Fixtures mirror eov-binding.test.ts (self-contained per suite, house pattern).
 */

function layers(): OntologyLayerDefinition[] {
  return [
    {
      source: { layer: "platform", familyId: 1, ontologyVersionId: 1, version: 1 },
      classes: [{
        key: "person", name: "Person", description: "",
        properties: [
          { key: "name", name: "name", type: "string", required: false, enumValues: null, isIdentifier: false },
        ],
      }],
      relations: [
        { key: "knows", name: "KNOWS", subjectClassKey: "person", objectClassKey: "person", matchWeight: 1, excludesMatching: false },
      ],
    },
    {
      source: { layer: "industry", familyId: 2, ontologyVersionId: 2, version: 1 },
      classes: [
        {
          key: "person", name: "Person", description: "",
          properties: [
            { key: "name", name: "name", type: "string", required: true, enumValues: null, isIdentifier: false },
          ],
        },
        {
          key: "bank", name: "Bank", description: "",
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
      source: { layer: "customer", familyId: 3, ontologyVersionId: 3, version: 1 },
      classes: [{
        key: "account", name: "Account", description: "",
        properties: [
          { key: "number", name: "number", type: "string", required: true, enumValues: null, isIdentifier: true },
        ],
      }],
      relations: [],
    },
  ];
}

async function insertFamily(db: Db, layer: "platform" | "industry" | "customer", orgId: number | null): Promise<number> {
  const result = await sql<{ id: string }>`
    insert into ontology_families (public_id, layer, org_id, name)
    values (${`fam${suffix()}`}, ${layer}, ${orgId}, ${`family ${suffix()}`})
    returning id
  `.execute(db);
  return Number(result.rows[0]!.id);
}

async function insertPublishedVersion(
  db: Db,
  input: {
    familyId: number;
    layer: "platform" | "industry" | "customer";
    orgId: number | null;
    version: number;
    parentFamilyId: number | null;
    def: OntologyLayerDefinition;
  },
): Promise<number> {
  const result = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name, version, status, ontology_family_id, parent_family_id)
    values (${`ont${suffix()}`}, ${input.layer}, ${input.orgId}, ${`version ${suffix()}`}, ${input.version},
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
    for (const prop of cls.properties) {
      await sql`
        insert into ontology_properties (class_id, name, property_key, type, required, enum_values, is_identifier)
        values (${Number(classRow.rows[0]!.id)}, ${prop.name}, ${prop.key}, ${prop.type}, ${prop.required},
                ${prop.enumValues === null ? null : JSON.stringify(prop.enumValues)}::jsonb, ${prop.isIdentifier})
      `.execute(db);
    }
  }
  for (const rel of input.def.relations) {
    const endpoint = async (key: string | null): Promise<number | null> => {
      if (key === null) return null;
      const row = await sql<{ id: string }>`
        select id from ontology_classes where ontology_id = ${versionId} and class_key = ${key}
      `.execute(db);
      return Number(row.rows[0]!.id);
    };
    await sql`
      insert into ontology_relations (ontology_id, name, relation_key, subject_class_id, object_class_id, match_weight, excludes_matching)
      values (${versionId}, ${rel.name}, ${rel.key}, ${await endpoint(rel.subjectClassKey)},
              ${await endpoint(rel.objectClassKey)}, ${rel.matchWeight}, ${rel.excludesMatching})
    `.execute(db);
  }
  await sql`update ontologies set status = 'published', published_at = now() where id = ${versionId}`.execute(db);
  return versionId;
}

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

interface BoundGraph {
  orgId: number;
  namespaceId: number;
  userId: number;
  graphId: number;
  graphPublicId: string;
  localOntologyId: number;
  platformFamily: number;
  industryFamily: number;
  customerFamily: number;
  platformVersion: number;
  industryVersion: number;
  customerVersion: number;
  transactions: GraphTransactions;
  binding: EovBindingService;
  eovId: number;
  eovPublicId: string;
}

async function seedBoundGraph(db: Db): Promise<BoundGraph> {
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
  const graphId = Number(graph.rows[0]!.id);
  const defs = layers();
  const platformFamily = await insertFamily(db, "platform", null);
  const industryFamily = await insertFamily(db, "industry", null);
  const customerFamily = await insertFamily(db, "customer", f.orgId);
  const platformVersion = await insertPublishedVersion(db, {
    familyId: platformFamily, layer: "platform", orgId: null, version: 1, parentFamilyId: null, def: defs[0]!,
  });
  const industryVersion = await insertPublishedVersion(db, {
    familyId: industryFamily, layer: "industry", orgId: null, version: 1, parentFamilyId: platformFamily, def: defs[1]!,
  });
  const customerVersion = await insertPublishedVersion(db, {
    familyId: customerFamily, layer: "customer", orgId: f.orgId, version: 1, parentFamilyId: industryFamily, def: defs[2]!,
  });
  await sql`update ontologies set parent_family_id = ${customerFamily} where id = ${localOntologyId}`.execute(db);

  const outbox = new PostgresOutboxWriter();
  const transactions = realTransactions(db, outbox);
  const binding = new EovBindingService(transactions);
  const result = await withTransaction(db, async (trx) => {
    const repo = new PostgresEovBindingRepository(trx, outbox);
    return repo.rebind((await repo.loadGraph(graphId))!, "initial", f.userId);
  });
  return {
    orgId: f.orgId, namespaceId: f.namespaceId, userId: f.userId,
    graphId, graphPublicId: graph.rows[0]!.public_id, localOntologyId,
    platformFamily, industryFamily, customerFamily,
    platformVersion, industryVersion, customerVersion,
    transactions, binding, eovId: result.eovId, eovPublicId: result.eovPublicId,
  };
}

async function publishIndustryV2(db: Db, t: BoundGraph, def: OntologyLayerDefinition): Promise<number> {
  await sql`update ontologies set status = 'archived' where id = ${t.industryVersion}`.execute(db);
  return insertPublishedVersion(db, {
    familyId: t.industryFamily, layer: "industry", orgId: null, version: 2, parentFamilyId: t.platformFamily, def,
  });
}

function additiveIndustryV2(): OntologyLayerDefinition {
  const def = layers()[1]!;
  return { ...def, classes: [...def.classes, { key: "broker", name: "Broker", description: "", properties: [] }] };
}

function breakingIndustryV2(): OntologyLayerDefinition {
  return {
    source: { layer: "industry", familyId: 2, ontologyVersionId: 2, version: 2 },
    classes: [{
      key: "person", name: "Person", description: "",
      properties: [
        { key: "name", name: "name", type: "string", required: true, enumValues: null, isIdentifier: false },
        { key: "email", name: "email", type: "string", required: true, enumValues: null, isIdentifier: false },
      ],
    }],
    relations: [],
  };
}

async function seedKnowledge(db: Db, t: BoundGraph) {
  const ontologyRepository = new PostgresOntologyRepository(db);
  const resolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));
  const ontology = new OntologyService(ontologyRepository, resolver, new PostgresGraphRepository(db));
  const entityRepository = new PostgresEntityRepository(db);
  const authority = fakeAuthority();
  const entities = new EntityService(entityRepository, ontology, authority, new PostgresEntityTransactions(db));
  const relations = new RelationService(new PostgresRelationRepository(db), entityRepository, ontology, authority, new PostgresRelationTransactions(db));
  const knowledgeTransactions = new PostgresKnowledgeTransactions(db, new PostgresOutboxWriter());
  const queryRepository = new PostgresGraphQueryRepository(db);
  const facts = new FactService(new PostgresFactRepository(db), entityRepository, ontology, authority, knowledgeTransactions, queryRepository);
  const events = new EventService(new PostgresEventRepository(db), entityRepository, ontology, authority, knowledgeTransactions, queryRepository);
  const bank = await entities.create({
    orgId: t.orgId, namespaceId: t.namespaceId, class: "Bank", name: "Acme Bank",
    properties: { name: "Acme Bank" }, createdBy: t.userId, status: "published",
  });
  const alice = await entities.create({
    orgId: t.orgId, namespaceId: t.namespaceId, class: "Person", name: "Alice",
    properties: { name: "Alice" }, createdBy: t.userId, status: "published",
  });
  await relations.create({
    orgId: t.orgId, namespaceId: t.namespaceId, subjectId: bank.id, objectId: alice.id,
    relationType: "ISSUES", createdBy: t.userId, status: "published",
  });
  await facts.create({
    orgId: t.orgId, namespaceId: t.namespaceId, subjectId: alice.id, predicate: "name",
    value: { type: "string", value: "Alice" }, validFrom: new Date("2026-01-01T00:00:00Z"), validTo: null, createdBy: t.userId,
  });
  await events.create({
    orgId: t.orgId, namespaceId: t.namespaceId, eventType: "meeting", subjectId: alice.id,
    occurredAt: new Date("2026-01-01T00:00:00Z"), createdBy: t.userId,
  });
  return { bank, alice };
}

async function publicIdOf(db: Db, table: "ontologies" | "ontology_families", id: number): Promise<string> {
  const result = await sql<{ public_id: string }>`
    select public_id from ${sql.ref(table)} where id = ${id}
  `.execute(db);
  return result.rows[0]!.public_id;
}

async function counts(db: Db, graphId: number) {
  const eovs = await sql<{ n: string }>`
    select count(*) as n from ontology_effective_versions where graph_id = ${graphId}
  `.execute(db);
  const events = await sql<{ n: string }>`
    select count(*) as n from graph_ontology_binding_events where graph_id = ${graphId}
  `.execute(db);
  return { eovs: Number(eovs.rows[0]!.n), events: Number(events.rows[0]!.n) };
}

describeDb("ontology view read model (task 2.2 wire contract)", () => {
  const getDb = useTestDb();

  it("view exposes the bound EOV with public provenance and initial history", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const view = await t.binding.view(t.graphId);

    expect(view.eovPublicId).toBe(t.eovPublicId);
    const row = await sql<{ content_hash: string; created_at: Date }>`
      select content_hash, created_at from ontology_effective_versions where id = ${t.eovId}
    `.execute(db);
    expect(view.contentHash).toBe(row.rows[0]!.content_hash);
    expect(view.createdAt.toISOString()).toBe(row.rows[0]!.created_at.toISOString());
    expect(view.resolvedView.classes.map((cls) => cls.key).sort()).toEqual(["account", "bank", "person"]);

    // Members carry public ids of the locked published versions, root -> leaf.
    expect(view.members).toEqual([
      { layer: "platform", version: 1, ontologyPublicId: await publicIdOf(db, "ontologies", t.platformVersion), familyPublicId: await publicIdOf(db, "ontology_families", t.platformFamily) },
      { layer: "industry", version: 1, ontologyPublicId: await publicIdOf(db, "ontologies", t.industryVersion), familyPublicId: await publicIdOf(db, "ontology_families", t.industryFamily) },
      { layer: "customer", version: 1, ontologyPublicId: await publicIdOf(db, "ontologies", t.customerVersion), familyPublicId: await publicIdOf(db, "ontology_families", t.customerFamily) },
    ]);

    // Every source version id in the snapshot resolves to a public label.
    const bank = view.resolvedView.classes.find((cls) => cls.key === "bank")!;
    expect(view.sourceLabels.get(bank.source.ontologyVersionId)).toEqual({
      ontologyPublicId: await publicIdOf(db, "ontologies", t.industryVersion),
      familyPublicId: await publicIdOf(db, "ontology_families", t.industryFamily),
    });
    expect(bank.inherited).toBe(true);

    expect(view.history).toHaveLength(1);
    expect(view.history[0]).toMatchObject({
      changeKind: "initial",
      fromEovPublicId: null,
      toEovPublicId: t.eovPublicId,
      reason: null,
    });
    expect(view.history[0]!.createdAt).toBeInstanceOf(Date);
  });

  it("graph-local items report a null family and rules survive the snapshot", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    await sql`
      insert into ontology_rules (ontology_id, expr, severity, expr_json)
      values (${t.localOntologyId}, '', 'error',
              ${JSON.stringify({ schema_version: 1, kind: "property_comparison", class_key: "project", property_key: "title", op: "ne", value: "" })}::jsonb)
    `.execute(db);
    const ontology = new GraphOntologyService(t.transactions);
    await ontology.createTag({
      orgId: t.orgId, graphPublicId: t.graphPublicId,
      name: "Project", description: "", properties: [{ name: "title", type: "string", required: true }],
      actorId: t.userId,
    });

    const view = await t.binding.view(t.graphId);
    const project = view.resolvedView.classes.find((cls) => cls.key === "project")!;
    expect(project.inherited).toBe(false);
    expect(project.source.familyId).toBeNull();
    // The local version has no family: its label must not invent one.
    expect(view.sourceLabels.get(project.source.ontologyVersionId)).toEqual({
      ontologyPublicId: await publicIdOf(db, "ontologies", t.localOntologyId),
      familyPublicId: null,
    });
    expect(view.resolvedView.rules).toHaveLength(1);
    expect(view.resolvedView.rules[0]).toMatchObject({
      severity: "error",
      inherited: false,
      rule: { kind: "property_comparison", class_key: "project", property_key: "title" },
    });
    expect(view.history.map((entry) => entry.changeKind)).toEqual(["local_change", "initial"]);
  });

  it("preview writes no EOV, binding event or outbox row", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    await publishIndustryV2(db, t, additiveIndustryV2());
    const before = await counts(db, t.graphId);
    const outboxBefore = await sql<{ n: string }>`select count(*) as n from outbox_events`.execute(db);

    const preview = await t.binding.previewUpgrade(t.graphId);
    expect(preview.upgradeAvailable).toBe(true);
    expect(await counts(db, t.graphId)).toEqual(before);
    const outboxAfter = await sql<{ n: string }>`select count(*) as n from outbox_events`.execute(db);
    expect(outboxAfter.rows[0]!.n).toBe(outboxBefore.rows[0]!.n);
    await expect(t.binding.current(t.graphId)).resolves.toBe(t.eovId);
  });

  it("blocked accept surfaces the impact report and changes nothing", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    const seeded = await seedKnowledge(db, t);
    await publishIndustryV2(db, t, breakingIndustryV2());
    const before = await counts(db, t.graphId);

    try {
      await t.binding.acceptUpgrade({ graphId: t.graphId, actorId: t.userId });
      expect.unreachable("accept must be blocked");
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).status).toBe(409);
      expect((error as AppError).code).toBe("ontology_upgrade_blocked");
      const impact = (error as AppError).details?.["impact"] as {
        affected: { entityCount: number };
        blockers: Array<{ kind: string; key: string; sample: string[] }>;
      };
      expect(impact.affected.entityCount).toBe(2);
      expect(impact.blockers.map((b) => `${b.kind}:${b.key}`).sort()).toEqual([
        "missing_required:person.email",
        "removed_class:bank",
        "removed_relation:issues",
      ]);
      expect(impact.blockers.find((b) => b.kind === "removed_class")!.sample).toEqual([seeded.bank.publicId]);
    }
    expect(await counts(db, t.graphId)).toEqual(before);
    await expect(t.binding.current(t.graphId)).resolves.toBe(t.eovId);
  });

  it("accept then rollback: view follows the binding, history is append-only newest first", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    await publishIndustryV2(db, t, additiveIndustryV2());
    const upgraded = await t.binding.acceptUpgrade({
      graphId: t.graphId, actorId: t.userId, reason: "add broker",
    });

    const afterAccept = await t.binding.view(t.graphId);
    expect(afterAccept.eovPublicId).toBe(upgraded.eovPublicId);
    expect(afterAccept.resolvedView.classes.some((cls) => cls.key === "broker")).toBe(true);
    expect(afterAccept.history.map((entry) => entry.changeKind)).toEqual(["upgrade", "initial"]);
    expect(afterAccept.history[0]).toMatchObject({
      fromEovPublicId: t.eovPublicId,
      toEovPublicId: upgraded.eovPublicId,
      reason: "add broker",
    });

    await t.binding.rollback({
      graphId: t.graphId, targetEovPublicId: t.eovPublicId, actorId: t.userId, reason: "revert broker",
    });
    const afterRollback = await t.binding.view(t.graphId);
    expect(afterRollback.eovPublicId).toBe(t.eovPublicId);
    expect(afterRollback.contentHash).not.toBe(afterAccept.contentHash);
    expect(afterRollback.resolvedView.classes.some((cls) => cls.key === "broker")).toBe(false);
    expect(afterRollback.history.map((entry) => entry.changeKind)).toEqual(["rollback", "upgrade", "initial"]);
    expect(afterRollback.history[0]).toMatchObject({
      fromEovPublicId: upgraded.eovPublicId,
      toEovPublicId: t.eovPublicId,
      reason: "revert broker",
    });
    // Every EOV row and event survives the rollback untouched.
    expect(await counts(db, t.graphId)).toEqual({ eovs: 2, events: 3 });
  });

  it("archived member versions still resolve their public labels in the bound view", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    await publishIndustryV2(db, t, additiveIndustryV2());

    // The binding still points at the EOV whose industry member is now archived.
    const view = await t.binding.view(t.graphId);
    expect(view.eovPublicId).toBe(t.eovPublicId);
    expect(view.members[1]).toEqual({
      layer: "industry",
      version: 1,
      ontologyPublicId: await publicIdOf(db, "ontologies", t.industryVersion),
      familyPublicId: await publicIdOf(db, "ontology_families", t.industryFamily),
    });
    const bank = view.resolvedView.classes.find((cls) => cls.key === "bank")!;
    expect(view.sourceLabels.get(bank.source.ontologyVersionId)?.ontologyPublicId).toBe(
      await publicIdOf(db, "ontologies", t.industryVersion),
    );
  });

  it("graphs without a binding fail closed with 404", async () => {
    const db = getDb();
    const t = await seedBoundGraph(db);
    await expect(t.binding.view(999999999)).rejects.toMatchObject({ code: "not_found", status: 404 });
  });
});
