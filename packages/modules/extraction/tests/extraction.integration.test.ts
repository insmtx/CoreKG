import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import { ConsumerRegistry, type Db } from "@corekg/framework";
import { PostgresExtractionRepository } from "../src/infrastructure/postgres-extraction.repository.js";
import { ExtractionService } from "../src/application/extraction-service.js";
import { registerExtractionConsumers } from "../src/application/consumers.js";
import { createGraphDirectory, createOntologyReader } from "@corekg/semantic";
import { describeDb, useTestDb } from "./support/db.js";

const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

async function seed(db: Db) {
  const suffix = id();
  const org = await sql<{ id: string }>`
    insert into organizations (public_id, name) values (${id()}, ${`org ${suffix}`}) returning id
  `.execute(db);
  const orgId = Number(org.rows[0]!.id);
  const user = await sql<{ id: string }>`
    insert into users (public_id, org_id, email)
    values (${id()}, ${orgId}, ${`${suffix}@example.test`}) returning id
  `.execute(db);
  const userId = Number(user.rows[0]!.id);
  const namespace = await sql<{ id: string }>`
    insert into namespaces (public_id, org_id, name)
    values (${id()}, ${orgId}, ${`namespace ${suffix}`})
    returning id
  `.execute(db);
  const namespaceId = Number(namespace.rows[0]!.id);

  const ontology = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name)
    values (${id()}, 'customer', ${orgId}, ${`graph:${suffix}`}) returning id
  `.execute(db);
  const ontologyId = Number(ontology.rows[0]!.id);
  const person = await sql<{ id: string }>`
    insert into ontology_classes (ontology_id, name) values (${ontologyId}, 'Person') returning id
  `.execute(db);

  const graphPublicId = id();
  const graph = await sql<{ id: string }>`
    insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, status)
    values (${graphPublicId}, ${orgId}, ${namespaceId}, ${ontologyId}, ${`graph ${suffix}`}, 'active')
    returning id
  `.execute(db);
  const graphId = Number(graph.rows[0]!.id);

  const docPublicId = id();
  const doc = await sql<{ id: string }>`
    insert into documents (public_id, org_id, namespace_id, title, status)
    values (${docPublicId}, ${orgId}, ${namespaceId}, 'Doc', 'active') returning id
  `.execute(db);
  const documentId = Number(doc.rows[0]!.id);
  const versionPublicId = id();
  const version = await sql<{ id: string }>`
    insert into document_versions (
      public_id, org_id, namespace_id, document_id, version_no, content_hash,
      storage_uri, parse_status, status
    ) values (
      ${versionPublicId}, ${orgId}, ${namespaceId}, ${documentId}, 1, ${"a".repeat(64)},
      's3://x', 'parsed', 'active'
    ) returning id
  `.execute(db);
  const versionId = Number(version.rows[0]!.id);
  await sql`
    update documents set current_version_id = ${versionId} where id = ${documentId}
  `.execute(db);

  const passage = await sql<{ id: string }>`
    insert into passages (
      public_id, org_id, namespace_id, document_id, document_version_id,
      section_no, content, token_count, block_refs
    ) values (
      ${id()}, ${orgId}, ${namespaceId}, ${documentId}, ${versionId},
      1, 'Alice works at Acme', 5, '{}'
    ) returning id
  `.execute(db);

  return {
    orgId,
    userId,
    namespaceId,
    graphPublicId,
    graphId,
    ontologyId,
    personClassId: Number(person.rows[0]!.id),
    documentId,
    documentPublicId: docPublicId,
    versionId,
    passageId: Number(passage.rows[0]!.id),
  };
}

describeDb("PostgresExtractionRepository", () => {
  const db = useTestDb();

  it("creates runs idempotently and lists candidates without duplicates", async () => {
    const handle = db();
    const f = await seed(handle);
    const repo = new PostgresExtractionRepository(handle);

    const first = await repo.createRun({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      graphId: f.graphId,
      documentId: f.documentId,
      documentVersionId: f.versionId,
      pipelineVersion: "v1",
      promptVersion: "v1",
      createdBy: f.userId,
    });
    expect(first.created).toBe(true);

    const replay = await repo.createRun({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      graphId: f.graphId,
      documentId: f.documentId,
      documentVersionId: f.versionId,
      pipelineVersion: "v1",
      promptVersion: "v1",
      createdBy: f.userId,
    });
    expect(replay.created).toBe(false);
    expect(replay.run.id).toBe(first.run.id);

    const candidates = [
      {
        targetType: "entity" as const,
        payload: { class: "Person", class_id: f.personClassId, name: "Alice", properties: {} },
        payloadHash: "hash-entity",
        confidence: 0.9,
        evidenceIds: [],
        validationErrors: [],
        effectiveOntologyVersionId: null,
      },
      {
        targetType: "entity" as const,
        payload: { class: "Person", class_id: f.personClassId, name: "Alice", properties: {} },
        payloadHash: "hash-entity",
        confidence: 0.9,
        evidenceIds: [],
        validationErrors: [],
        effectiveOntologyVersionId: null,
      },
    ];
    const inserted = await repo.insertCandidates(first.run, candidates);
    expect(inserted).toBe(1);

    const listed = await repo.listCandidates(first.run.id);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.payload).toMatchObject({ name: "Alice" });
  });

  it("resolves parsed version targets and passages", async () => {
    const handle = db();
    const f = await seed(handle);
    const repo = new PostgresExtractionRepository(handle);

    const targets = await repo.resolveVersionTargets({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      graphId: f.graphId,
      documentPublicIds: [f.documentPublicId],
      versionPublicIds: undefined,
    });
    expect(targets).toEqual([
      {
        documentId: f.documentId,
        documentPublicId: f.documentPublicId,
        documentTitle: "Doc",
        versionId: f.versionId,
        versionPublicId: expect.any(String),
        contentHash: "a".repeat(64),
        effectiveOntologyVersionId: null,
        effectiveOntologyPublicId: null,
        effectiveOntologyContentHash: null,
      },
    ]);

    const passages = await repo.passagesForVersion(f.versionId);
    expect(passages).toHaveLength(1);
    expect(passages[0]?.content).toBe("Alice works at Acme");
  });

  it("exposes graph directory and ontology vocabulary to extraction", async () => {
    const handle = db();
    const f = await seed(handle);
    const directory = createGraphDirectory(handle);
    const graph = await directory.find(f.orgId, f.graphPublicId);
    expect(graph).toMatchObject({
      namespaceId: f.namespaceId,
      ontologyId: f.ontologyId,
    });

    const byId = await directory.findById(f.graphId);
    expect(byId?.orgId).toBe(f.orgId);
    const byNamespace = await directory.findByNamespace(f.orgId, f.namespaceId);
    expect(byNamespace?.id).toBe(f.graphId);

    const vocabulary = await createOntologyReader(handle).read(f.ontologyId);
    expect(vocabulary.classes.map((item) => item.name)).toContain("Person");
  });

  it("auto-triggers one run per passage.created and isolates other namespaces", async () => {
    const handle = db();
    const f = await seed(handle);
    const repo = new PostgresExtractionRepository(handle);
    const directory = createGraphDirectory(handle);
    const enqueued: Array<{ runId: number; blockIndex: number; attempt: number }> = [];
    const service = new ExtractionService(
      repo,
      directory,
      {
        async submit(input) {
          enqueued.push({ runId: input.runId, blockIndex: input.blockIndex, attempt: input.attempt });
          return { created: true };
        },
      },
      { ontology: createOntologyReader(handle) },
    );
    const registry = new ConsumerRegistry();
    registerExtractionConsumers(registry, { trigger: service });
    const handler = registry.consumersFor("passage.created")[0]!.handler;
    const event = (
      orgId: number,
      namespaceId: number,
    ) => ({
      event_id: id(),
      event_type: "passage.created",
      event_version: 1,
      aggregate_type: "document",
      aggregate_id: String(f.documentId),
      aggregate_version: 1,
      org_id: String(orgId),
      namespace_id: String(namespaceId),
      occurred_at: "2026-12-15T00:00:00.000Z",
      trace_id: id(),
      payload: { document_version_id: String(f.versionId), passage_count: 1 },
    });

    await handler(event(f.orgId, f.namespaceId) as never);

    expect(enqueued).toEqual([{ runId: expect.any(Number), blockIndex: 0, attempt: 1 }]);
    expect((await repo.listRuns({ orgId: f.orgId, graphId: f.graphId, limit: 10 })).items).toHaveLength(1);
    const runs = await sql<{ namespace_id: string }>`
      select namespace_id from extraction_runs
      where graph_id = ${f.graphId}
    `.execute(handle);
    expect(runs.rows).toEqual([
      { namespace_id: String(f.namespaceId) },
    ]);

    const otherNamespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${id()}, ${f.orgId}, ${`other ${id()}`}) returning id
    `.execute(handle);
    const otherNamespaceId = Number(otherNamespace.rows[0]!.id);
    const otherOntology = await sql<{ id: string }>`
      insert into ontologies (public_id, layer, org_id, name)
      values (${id()}, 'customer', ${f.orgId}, ${`graph:${id()}`}) returning id
    `.execute(handle);
    const otherGraphId = Number(
      (
        await sql<{ id: string }>`
          insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, status)
          values (${id()}, ${f.orgId}, ${otherNamespaceId}, ${otherOntology.rows[0]!.id}, ${`graph ${id()}`}, 'active')
          returning id
        `.execute(handle)
      ).rows[0]!.id,
    );

    await handler(event(f.orgId, otherNamespaceId) as never);
    expect((await repo.listRuns({ orgId: f.orgId, graphId: otherGraphId, limit: 10 })).items).toEqual([]);
    expect(enqueued).toHaveLength(1);
  });
});
