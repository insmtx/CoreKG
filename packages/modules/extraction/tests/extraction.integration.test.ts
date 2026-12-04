import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import type { Db } from "@corekg/framework";
import { PostgresExtractionRepository } from "../src/infrastructure/postgres-extraction.repository.js";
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
  const workspace = await sql<{ id: string }>`
    insert into knowledge_workspaces (public_id, org_id, name)
    values (${id()}, ${orgId}, ${`ws ${suffix}`}) returning id
  `.execute(db);
  const space = await sql<{ id: string }>`
    insert into knowledge_spaces (public_id, org_id, workspace_id, name, type)
    values (${id()}, ${orgId}, ${workspace.rows[0]!.id}, ${`space ${suffix}`}, 'graph')
    returning id
  `.execute(db);
  const spaceId = Number(space.rows[0]!.id);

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
    insert into knowledge_graphs (public_id, org_id, space_id, ontology_id, name, status)
    values (${graphPublicId}, ${orgId}, ${spaceId}, ${ontologyId}, ${`graph ${suffix}`}, 'active')
    returning id
  `.execute(db);
  const graphId = Number(graph.rows[0]!.id);

  const docPublicId = id();
  const doc = await sql<{ id: string }>`
    insert into documents (public_id, org_id, space_id, title, status)
    values (${docPublicId}, ${orgId}, ${spaceId}, 'Doc', 'active') returning id
  `.execute(db);
  const documentId = Number(doc.rows[0]!.id);
  const versionPublicId = id();
  const version = await sql<{ id: string }>`
    insert into document_versions (
      public_id, org_id, space_id, document_id, version_no, content_hash,
      storage_uri, parse_status, status
    ) values (
      ${versionPublicId}, ${orgId}, ${spaceId}, ${documentId}, 1, ${"a".repeat(64)},
      's3://x', 'parsed', 'active'
    ) returning id
  `.execute(db);
  const versionId = Number(version.rows[0]!.id);
  await sql`
    update documents set current_version_id = ${versionId} where id = ${documentId}
  `.execute(db);

  const passage = await sql<{ id: string }>`
    insert into passages (
      public_id, org_id, space_id, document_id, document_version_id,
      section_no, content, token_count, block_refs
    ) values (
      ${id()}, ${orgId}, ${spaceId}, ${documentId}, ${versionId},
      1, 'Alice works at Acme', 5, '{}'
    ) returning id
  `.execute(db);

  return {
    orgId,
    userId,
    spaceId,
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
      spaceId: f.spaceId,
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
      spaceId: f.spaceId,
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
        payload: { class_id: f.personClassId, name: "Alice", properties: {} },
        payloadHash: "hash-entity",
        confidence: 0.9,
        evidenceIds: [],
      },
      {
        targetType: "entity" as const,
        payload: { class_id: f.personClassId, name: "Alice", properties: {} },
        payloadHash: "hash-entity",
        confidence: 0.9,
        evidenceIds: [],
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
      spaceId: f.spaceId,
      documentPublicIds: [f.documentPublicId],
    });
    expect(targets).toEqual([
      {
        documentId: f.documentId,
        documentPublicId: f.documentPublicId,
        versionId: f.versionId,
        versionPublicId: expect.any(String),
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
    expect(graph).toMatchObject({ spaceId: f.spaceId, ontologyId: f.ontologyId });

    const byId = await directory.findById(f.graphId);
    expect(byId?.orgId).toBe(f.orgId);

    const vocabulary = await createOntologyReader(handle).read(f.ontologyId);
    expect(vocabulary.classes.map((item) => item.name)).toContain("Person");
  });
});
