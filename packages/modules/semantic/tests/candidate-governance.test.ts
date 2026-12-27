import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import { candidateValidationErrorSchema } from "@corekg/contracts";
import { PostgresOutboxWriter, withTransaction, type Db } from "@corekg/framework";
import { EntityOperationService } from "../src/application/entity-operation-service.js";
import { EntityService } from "../src/application/entity-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { OntologyService } from "../src/application/ontology-service.js";
import type { Entity } from "../src/domain/entity.js";
import { PostgresEntityOperationTransactions } from "../src/infrastructure/postgres-entity-operation.repository.js";
import { PostgresEntityRepository, PostgresEntityTransactions } from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { createExtractionCandidateValidator } from "../src/infrastructure/extraction-candidate-validator.js";
import { createGraphPublicationWriter } from "../src/infrastructure/graph-publication.writer.js";
import { PostgresEovBindingRepository } from "../src/infrastructure/postgres-eov-binding.repository.js";
import { dbAuthority } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";
import { createBoundGraph, createNamespace, type BoundGraphFixture } from "./support/fixtures.js";

const shortId = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

function ontologyOf(db: Db): OntologyService {
  return new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
}

function services(db: Db) {
  const ontology = ontologyOf(db);
  const entities = new EntityService(
    new PostgresEntityRepository(db),
    ontology,
    dbAuthority(db),
    new PostgresEntityTransactions(db),
  );
  const operations = new EntityOperationService(
    new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter()),
    ontology,
  );
  return { ontology, entities, operations };
}

async function person(entities: EntityService, f: BoundGraphFixture, name: string): Promise<Entity> {
  return entities.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    class: "Person",
    name,
    properties: { name },
    createdBy: f.userId,
    status: "published",
  });
}

describeDb("candidate governance (real PG)", () => {
  const getDb = useTestDb();

  it("validator resolves logical keys against the bound EOV and tolerates unbound graphs", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities } = services(db);
    const validator = createExtractionCandidateValidator(db);
    // Person comes from the inherited platform core family, not the local ontology.
    const seed = await person(entities, f, "Seed");

    const resolved = await validator.validate({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      graphId: f.graphId,
      targetType: "entity",
      payload: { class: "Person", class_id: null, name: "Alice", properties: { name: "Alice" } },
    });
    expect(resolved.errors).toEqual([]);
    expect(resolved.effectiveOntologyVersionId).toBe(f.eovId);
    expect(resolved.payload).toMatchObject({ class: "person", name: "Alice" });
    expect((resolved.payload as { class_id: number | null }).class_id).toBe(seed.classId);

    const unknown = await validator.validate({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      graphId: f.graphId,
      targetType: "entity",
      payload: { class: "Spirit", class_id: null, name: "Ghost", properties: {} },
    });
    expect(unknown.errors.map((e) => e.code)).toContain("unknown_class");
    expect((unknown.payload as { class_id: number | null }).class_id).toBeNull();

    // Unbound legacy graph: payload untouched, no EOV checks, null stamp.
    const legacy = await createNamespace(db);
    const legacyOntology = Number(
      (await sql<{ id: string }>`
        insert into ontologies (public_id, layer, org_id, name, version)
        values (${shortId()}, 'customer', ${legacy.orgId}, ${`legacy-${shortId()}`}, 1) returning id
      `.execute(db)).rows[0]!.id,
    );
    const legacyGraph = Number(
      (await sql<{ id: string }>`
        insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, created_by)
        values (${shortId()}, ${legacy.orgId}, ${legacy.namespaceId}, ${legacyOntology}, 'legacy', ${legacy.userId})
        returning id
      `.execute(db)).rows[0]!.id,
    );
    const payload = { class: "Anything", class_id: null, name: "Legacy", properties: {} };
    const untouched = await validator.validate({
      orgId: legacy.orgId,
      namespaceId: legacy.namespaceId,
      graphId: legacyGraph,
      targetType: "entity",
      payload,
    });
    expect(untouched.errors).toEqual([]);
    expect(untouched.effectiveOntologyVersionId).toBeNull();
    expect(untouched.payload).toEqual(payload);
  });

  it("re-resolves class/type and endpoint classes from edited text when stale ids are cleared (Task 2.6 I1)", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { ontology, entities } = services(db);
    const validator = createExtractionCandidateValidator(db);
    const alice = await person(entities, f, "Alice");
    const bob = await person(entities, f, "Bob");
    const acme = await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Organization", name: "Acme",
      properties: { name: "Acme" }, createdBy: f.userId, status: "published",
    });
    const employedBy = await ontology.resolveRelationType(f.namespaceId, { name: "EMPLOYED_BY" });
    expect(employedBy).toBeDefined();

    // Entity: class text kept, stale class_id cleared -> resolves class from text.
    const entity = await validator.validate({
      orgId: f.orgId, namespaceId: f.namespaceId, graphId: f.graphId, targetType: "entity",
      payload: { class: "Person", class_id: null, name: "Alice", properties: { name: "Alice" } },
    });
    expect(entity.errors).toEqual([]);
    expect((entity.payload as { class_id: number }).class_id).toBe(alice.classId);

    // Relation: type text kept, stale type_id cleared -> resolves type from text.
    // subject_name edited to Bob with subject_tag_id cleared -> the endpoint class
    // is re-resolved from the name, so no spurious class_mismatch blocks the edit.
    const relation = await validator.validate({
      orgId: f.orgId, namespaceId: f.namespaceId, graphId: f.graphId, targetType: "relation",
      payload: {
        type: "EMPLOYED_BY", type_id: null,
        subject_name: "Bob", subject_tag_id: null,
        object_name: "Acme", object_tag_id: acme.classId,
        properties: {},
      },
    });
    expect(relation.errors).toEqual([]);
    expect((relation.payload as { type_id: number }).type_id).toBe(employedBy!.relationTypeId);
    expect((relation.payload as { subject_tag_id: number }).subject_tag_id).toBe(bob.classId);

    // A genuinely wrong endpoint class is still flagged: the name resolves to
    // Organization, which EMPLOYED_BY does not accept as a subject.
    const mismatch = await validator.validate({
      orgId: f.orgId, namespaceId: f.namespaceId, graphId: f.graphId, targetType: "relation",
      payload: {
        type: "", type_id: employedBy!.relationTypeId,
        subject_name: "Acme", subject_tag_id: null,
        object_name: "Acme", object_tag_id: acme.classId,
        properties: {},
      },
    });
    expect(mismatch.errors.map((e) => e.code)).toContain("class_mismatch");
  });

  it("writer reports link kinds and accumulates auxiliary publications", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { ontology, entities } = services(db);
    const writer = createGraphPublicationWriter(db);
    const seed = await person(entities, f, "Seed");
    const classId = seed.classId;

    const created = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity", createdBy: f.userId,
      payload: { class_id: classId, name: "Writer Wendy", properties: { name: "Writer Wendy" } },
      confidence: null,
    });
    expect(created).toMatchObject({ status: "published", linkKind: "created", related: [] });

    const again = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity", createdBy: f.userId,
      payload: { class_id: classId, name: "Writer Wendy", properties: {} },
      confidence: null,
    });
    expect(again).toMatchObject({ status: "published", linkKind: "updated" });

    // Draft promotion is an update, not a create.
    const draft = await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Draft Dana",
      properties: { name: "Draft Dana" }, createdBy: f.userId,
    });
    const promoted = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity", createdBy: f.userId,
      payload: { class_id: classId, name: "Draft Dana", properties: {} },
      confidence: null,
    });
    expect(promoted).toMatchObject({ status: "published", linkKind: "updated", targetId: draft.id });

    // Relation auto-publishes both endpoints as auxiliaries (RELATED_TO is in the bound EOV).
    const relatedTo = await ontology.resolveRelationType(f.namespaceId, { name: "RELATED_TO" });
    expect(relatedTo).toBeDefined();
    const relation = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "relation", createdBy: f.userId,
      payload: {
        type_id: relatedTo!.relationTypeId,
        subject_name: "Edge Subject", object_name: "Edge Object",
        subject_tag_id: classId, object_tag_id: classId,
      },
      confidence: null,
    });
    expect(relation.status).toBe("published");
    if (relation.status !== "published") throw new Error("unreachable");
    expect(relation.linkKind).toBe("created");
    expect(relation.related).toHaveLength(2);
    expect(relation.related.every((item) => item.targetType === "entity" && item.linkKind === "created")).toBe(true);

    // Self-loops stay unsupported (structural), not invalid.
    const blocked = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "relation", createdBy: f.userId,
      payload: {
        type_id: relatedTo!.relationTypeId,
        subject_name: "Edge Subject", object_name: "Edge Subject",
        subject_tag_id: classId, object_tag_id: classId,
      },
      confidence: null,
    });
    expect(blocked).toMatchObject({ status: "unsupported", reason: "relation_self_loop" });
  });

  it("writer enforces structural ontology errors on primary publishes; auxiliaries stay tolerant", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { ontology, entities } = services(db);
    const writer = createGraphPublicationWriter(db);
    const alice = await person(entities, f, "Alice");
    const bob = await person(entities, f, "Bob");
    const employedBy = await ontology.resolveRelationType(f.namespaceId, { name: "EMPLOYED_BY" });
    expect(employedBy).toBeDefined();

    // Primary entity insert missing the required platform-core Person.name.
    const missing = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity", createdBy: f.userId,
      payload: { class_id: alice.classId, name: "No Props", properties: {} }, confidence: null,
    });
    expect(missing).toMatchObject({
      status: "invalid",
      errors: [expect.objectContaining({ code: "missing_required", field: "name" })],
    });

    // Primary relation whose object endpoint class mismatches EMPLOYED_BY (Organization).
    const mismatched = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "relation", createdBy: f.userId,
      payload: {
        type_id: employedBy!.relationTypeId,
        subject_name: "Alice", object_name: "Bob",
        subject_tag_id: alice.classId, object_tag_id: bob.classId,
      },
      confidence: null,
    });
    expect(mismatched).toMatchObject({
      status: "invalid",
      errors: [expect.objectContaining({ code: "class_mismatch", field: "object" })],
    });

    // Neither rejected publish wrote anything.
    const entityCount = await sql<{ n: string }>`
      select count(*)::text as n from entities where namespace_id = ${f.namespaceId}
    `.execute(db);
    expect(entityCount.rows[0]!.n).toBe("2");
    const relationCount = await sql<{ n: string }>`
      select count(*)::text as n from relations where namespace_id = ${f.namespaceId}
    `.execute(db);
    expect(relationCount.rows[0]!.n).toBe("0");

    // Auxiliary endpoint auto-publish stays tolerant: Fresh Org is created with
    // properties:{} even though Organization.name is required.
    const orgSeed = await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Organization", name: "Seed Org",
      properties: { name: "Seed Org" }, createdBy: f.userId, status: "published",
    });
    const withAux = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "relation", createdBy: f.userId,
      payload: {
        type_id: employedBy!.relationTypeId,
        subject_name: "Alice", object_name: "Fresh Org",
        subject_tag_id: alice.classId, object_tag_id: orgSeed.classId,
      },
      confidence: null,
    });
    expect(withAux.status).toBe("published");
    if (withAux.status !== "published") throw new Error("unreachable");
    // Alice resolves as an updated auxiliary; Fresh Org is created with properties:{}.
    expect(withAux.related).toHaveLength(2);
    const created = withAux.related.find((item) => item.linkKind === "created");
    expect(created).toMatchObject({ targetType: "entity" });
    const aux = await sql<{ properties: Record<string, unknown> }>`
      select properties from entities where id = ${created!.targetId}
    `.execute(db);
    expect(aux.rows[0]!.properties).toEqual({});
  });

  it("non-published outcomes roll back auxiliary writes and outbox events", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { ontology, entities } = services(db);
    const writer = createGraphPublicationWriter(db);
    const seed = await person(entities, f, "Seed");
    const employedBy = await ontology.resolveRelationType(f.namespaceId, { name: "EMPLOYED_BY" });
    const relatedTo = await ontology.resolveRelationType(f.namespaceId, { name: "RELATED_TO" });
    expect(employedBy).toBeDefined();
    expect(relatedTo).toBeDefined();

    const counts = async () => {
      const n = async (table: string) => (await sql<{ n: string }>`
        select count(*)::text as n from ${sql.table(table)} where namespace_id = ${f.namespaceId}
      `.execute(db)).rows[0]!.n;
      return { entities: await n("entities"), relations: await n("relations"), facts: await n("facts"), outbox: await n("outbox_events") };
    };
    const before = await counts();

    // Endpoints do NOT pre-exist: resolveEntity inserts auxiliaries before
    // validateRelation flags the Person object endpoint; all of it rolls back.
    const mismatched = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "relation", createdBy: f.userId,
      payload: {
        type_id: employedBy!.relationTypeId,
        subject_name: "Fresh Subj", object_name: "Fresh Obj",
        subject_tag_id: seed.classId, object_tag_id: seed.classId,
      },
      confidence: null,
    });
    expect(mismatched).toMatchObject({
      status: "invalid",
      errors: [expect.objectContaining({ code: "class_mismatch", field: "object" })],
    });
    expect(await counts()).toEqual(before);

    // Self-loop with a brand-new endpoint: the auxiliary insert rolls back too.
    const selfLoop = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "relation", createdBy: f.userId,
      payload: {
        type_id: relatedTo!.relationTypeId,
        subject_name: "Solo", object_name: "Solo",
        subject_tag_id: seed.classId, object_tag_id: seed.classId,
      },
      confidence: null,
    });
    expect(selfLoop).toMatchObject({ status: "unsupported", reason: "relation_self_loop" });
    expect(await counts()).toEqual(before);

    // Fact conflict: the first publish promotes the draft subject and commits;
    // the conflicting second publish must not mutate anything further.
    const draft = await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Draft Sub",
      properties: { name: "Draft Sub" }, createdBy: f.userId,
    });
    const factPayload = (value: string) => ({
      subject_name: "Draft Sub", subject_tag_id: seed.classId,
      predicate: "description", value: { type: "string", value },
    });
    const first = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "fact", createdBy: f.userId,
      payload: factPayload("first"), confidence: null,
    });
    expect(first.status).toBe("published");
    const afterFirst = await counts();
    const subjectVersion = (await sql<{ version: number }>`select version from entities where id = ${draft.id}`.execute(db)).rows[0]!.version;
    const conflicting = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "fact", createdBy: f.userId,
      payload: factPayload("second"), confidence: null,
    });
    expect(conflicting).toMatchObject({ status: "conflict" });
    expect(await counts()).toEqual(afterFirst);
    expect((await sql<{ version: number }>`select version from entities where id = ${draft.id}`.execute(db)).rows[0]!.version).toBe(subjectVersion);
  });

  it("merge and split append candidate publication mappings inside the operation", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");

    // Minimal extraction provenance for candidates in this namespace.
    const documentId = Number(
      (await sql<{ id: string }>`
        insert into documents (public_id, org_id, namespace_id, title)
        values (${shortId()}, ${f.orgId}, ${f.namespaceId}, 'Doc') returning id
      `.execute(db)).rows[0]!.id,
    );
    const versionId = Number(
      (await sql<{ id: string }>`
        insert into document_versions (public_id, org_id, namespace_id, document_id, version_no, content_hash, storage_uri)
        values (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${documentId}, 1, ${"a".repeat(64)}, 's3://x') returning id
      `.execute(db)).rows[0]!.id,
    );
    const runId = Number(
      (await sql<{ id: string }>`
        insert into extraction_runs (
          public_id, org_id, namespace_id, graph_id, document_id, document_version_id,
          pipeline_version, prompt_version, status
        ) values (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${f.graphId}, ${documentId}, ${versionId}, 'v1', 'v1', 'succeeded')
        returning id
      `.execute(db)).rows[0]!.id,
    );
    const candidateIds: number[] = [];
    for (const hash of ["map-h1", "map-h2", "map-h3", "map-h4"]) {
      candidateIds.push(Number(
        (await sql<{ id: string }>`
          insert into candidates (public_id, org_id, namespace_id, run_id, target_type, payload, payload_hash)
          values (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${runId}, 'entity',
                  ${JSON.stringify({ class: "Person", class_id: null, name: "Alicia", properties: {} })}::jsonb, ${hash})
          returning id
        `.execute(db)).rows[0]!.id,
      ));
    }
    const [created, updated, mergedOnly, aliceCreated] = candidateIds as [number, number, number, number];
    await sql`
      insert into candidate_publications (candidate_id, target_type, target_id, target_public_id, link_kind, publish_record_id)
      values
        (${created}, 'entity', ${alicia.id}, ${alicia.publicId}, 'created', null),
        (${updated}, 'entity', ${alicia.id}, ${alicia.publicId}, 'updated', null),
        (${mergedOnly}, 'entity', ${alicia.id}, ${alicia.publicId}, 'merged_into', null),
        (${aliceCreated}, 'entity', ${alice.id}, ${alice.publicId}, 'created', null)
    `.execute(db);

    await operations.merge({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      canonicalPublicId: alice.publicId,
      mergedPublicId: alicia.publicId,
      actorId: f.userId,
      reason: "same person",
      idempotencyKey: "map-merge",
    });

    // Every mapping of the merged entity follows, regardless of link kind.
    const afterMerge = await sql<{ candidate_id: string; target_public_id: string; publish_record_id: string | null }>`
      select candidate_id, target_public_id, publish_record_id
      from candidate_publications
      where target_id = ${alice.id} and link_kind = 'merged_into' order by candidate_id
    `.execute(db);
    expect(afterMerge.rows).toHaveLength(3);
    expect(afterMerge.rows.every((row) => row.target_public_id === alice.publicId)).toBe(true);
    expect(afterMerge.rows.every((row) => row.publish_record_id === null)).toBe(true);
    expect(new Set(afterMerge.rows.map((row) => Number(row.candidate_id)))).toEqual(
      new Set([created, updated, mergedOnly]),
    );

    // Split restores Alicia; only created/updated mappings of the source follow.
    const split = await operations.split({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      sourcePublicId: alice.publicId,
      splits: [{ name: "Alicia" }],
      actorId: f.userId,
      reason: "not the same person",
      idempotencyKey: "map-split",
    });
    const produced = split.affected.find(
      (c) => c.targetType === "entity" && (c.action === "restore" || c.action === "create"),
    );
    expect(produced).toBeDefined();
    expect(produced!.targetPublicId).toBe(alicia.publicId);
    const splitRows = await sql<{ candidate_id: string; target_id: string; target_public_id: string }>`
      select candidate_id, target_id, target_public_id from candidate_publications
      where link_kind = 'split_into' order by candidate_id
    `.execute(db);
    expect(splitRows.rows).toHaveLength(1);
    expect(Number(splitRows.rows[0]!.candidate_id)).toBe(aliceCreated);
    expect(Number(splitRows.rows[0]!.target_id)).toBe(alicia.id);
    expect(splitRows.rows[0]!.target_public_id).toBe(alicia.publicId);
    // merged_into mappings never propagate through split; the source keeps its own rows.
    expect(splitRows.rows.some((row) => Number(row.target_id) === alice.id)).toBe(false);
  });

  it("writer invalid errors map to the contracts snake_case wire shape", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities } = services(db);
    const alice = await person(entities, f, "Alice");
    // A regex rule on the inherited person class, added to the graph-local
    // ontology and rebound so the writer enforces it on the insert path.
    const rule = await sql<{ id: string }>`
      insert into ontology_rules (ontology_id, severity, expr_json)
      values (${f.localOntologyId}, 'error', ${JSON.stringify({
        schema_version: 1, kind: "property_regex", class_key: "person", property_key: "name", pattern: "^A",
      })}::jsonb)
      returning id
    `.execute(db);
    await withTransaction(db, async (trx) => {
      const repo = new PostgresEovBindingRepository(trx, new PostgresOutboxWriter());
      const context = await repo.loadGraph(f.graphId);
      await repo.rebind(context!, "local_change", f.userId);
    });
    const writer = createGraphPublicationWriter(db);
    const outcome = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity", createdBy: f.userId,
      payload: { class_id: alice.classId, name: "Bob", properties: { name: "Bob" } },
      confidence: null,
    });
    expect(outcome.status).toBe("invalid");
    if (outcome.status !== "invalid") throw new Error("unreachable");
    expect(outcome.errors).toEqual([
      expect.objectContaining({
        code: "ontology_rule_violation",
        rule_id: Number(rule.rows[0]!.id),
        rule_kind: "property_regex",
        object_type: "entity",
      }),
    ]);
    for (const error of outcome.errors) {
      expect(candidateValidationErrorSchema.safeParse(error).success).toBe(true);
      expect(error).not.toHaveProperty("ruleId");
      expect(error).not.toHaveProperty("ruleKind");
      expect(error).not.toHaveProperty("objectType");
    }
  });
});
