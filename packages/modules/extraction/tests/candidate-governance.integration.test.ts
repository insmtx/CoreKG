import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import { type Db } from "@corekg/framework";
import { createExtractionCandidateValidator } from "@corekg/semantic";
import { CandidateService } from "../src/application/candidate-service.js";
import { hashPayload, sha256Hex } from "../src/application/extraction-output.js";
import { PostgresExtractionRepository } from "../src/infrastructure/postgres-extraction.repository.js";
import { describeDb, useTestDb } from "./support/db.js";

const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);
const passageContent = "Alice 在 Acme 工作😀。";

async function seed(db: Db) {
  const suffix = id();
  const orgId = Number(
    (await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${id()}, ${`org ${suffix}`}) returning id
    `.execute(db)).rows[0]!.id,
  );
  const userId = Number(
    (await sql<{ id: string }>`
      insert into users (public_id, org_id, email) values (${id()}, ${orgId}, ${`${suffix}@example.test`}) returning id
    `.execute(db)).rows[0]!.id,
  );
  const namespaceId = Number(
    (await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${id()}, ${orgId}, ${`ns ${suffix}`}) returning id
    `.execute(db)).rows[0]!.id,
  );
  const ontologyId = Number(
    (await sql<{ id: string }>`
      insert into ontologies (public_id, layer, org_id, name) values (${id()}, 'customer', ${orgId}, ${`ont ${suffix}`}) returning id
    `.execute(db)).rows[0]!.id,
  );
  const personClassId = Number(
    (await sql<{ id: string }>`
      insert into ontology_classes (ontology_id, name) values (${ontologyId}, 'Person') returning id
    `.execute(db)).rows[0]!.id,
  );
  const graphId = Number(
    (await sql<{ id: string }>`
      insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, status)
      values (${id()}, ${orgId}, ${namespaceId}, ${ontologyId}, ${`graph ${suffix}`}, 'active') returning id
    `.execute(db)).rows[0]!.id,
  );
  const documentId = Number(
    (await sql<{ id: string }>`
      insert into documents (public_id, org_id, namespace_id, title, status)
      values (${id()}, ${orgId}, ${namespaceId}, 'Doc', 'active') returning id
    `.execute(db)).rows[0]!.id,
  );
  const versionPublicId = id();
  const versionId = Number(
    (await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no, content_hash, storage_uri, parse_status, status
      ) values (
        ${versionPublicId}, ${orgId}, ${namespaceId}, ${documentId}, 1, ${"a".repeat(64)}, 's3://x', 'parsed', 'active'
      ) returning id
    `.execute(db)).rows[0]!.id,
  );
  const passagePublicId = id();
  const passageId = Number(
    (await sql<{ id: string }>`
      insert into passages (
        public_id, org_id, namespace_id, document_id, document_version_id, section_no, content, token_count, block_refs
      ) values (
        ${passagePublicId}, ${orgId}, ${namespaceId}, ${documentId}, ${versionId}, 1, ${passageContent}, 8, '{}'
      ) returning id
    `.execute(db)).rows[0]!.id,
  );
  const evidenceId = Number(
    (await sql<{ id: string }>`
      insert into evidences (
        public_id, org_id, namespace_id, document_id, document_version_id, passage_id,
        evidence_type, content, content_hash
      ) values (
        ${id()}, ${orgId}, ${namespaceId}, ${documentId}, ${versionId}, ${passageId},
        'document_passage', ${passageContent}, ${sha256Hex(passageContent)}
      ) returning id
    `.execute(db)).rows[0]!.id,
  );

  const repo = new PostgresExtractionRepository(db);
  const { run } = await repo.createRun({
    orgId,
    namespaceId,
    graphId,
    documentId,
    documentVersionId: versionId,
    pipelineVersion: "v1",
    promptVersion: "v1",
    createdBy: userId,
  });
  await repo.insertCandidates(run, [
    {
      targetType: "entity",
      payload: { class: "Person", class_id: personClassId, name: "Alice", properties: {} },
      payloadHash: "gov-h1",
      confidence: 0.9,
      evidenceIds: [evidenceId],
      validationErrors: [],
      effectiveOntologyVersionId: null,
    },
    {
      targetType: "entity",
      payload: { class: "Spirit", class_id: null, name: "Ghost", properties: {} },
      payloadHash: "gov-h2",
      confidence: 0.4,
      evidenceIds: [],
      validationErrors: [{ code: "unknown_class", field: "class", object_type: "entity" }],
      effectiveOntologyVersionId: null,
    },
    {
      targetType: "relation",
      payload: {
        type: "EMPLOYED_BY", type_id: null,
        subject_name: "Alice", object_name: "Acme",
        subject_tag_id: null, object_tag_id: null, properties: {},
      },
      payloadHash: "gov-h3",
      confidence: 0.8,
      evidenceIds: [],
      validationErrors: [],
      effectiveOntologyVersionId: null,
    },
  ]);
  const candidates = await repo.listCandidates(run.id);
  const alice = candidates.find((c) => (c.payload as { name?: string }).name === "Alice")!;
  const ghost = candidates.find((c) => (c.payload as { name?: string }).name === "Ghost")!;
  const relation = candidates.find((c) => c.targetType === "relation")!;
  return {
    repo, orgId, userId, namespaceId, graphId, personClassId,
    versionPublicId, passagePublicId, evidenceId, run, alice, ghost, relation,
  };
}

function service(f: Awaited<ReturnType<typeof seed>>, db: Db): CandidateService {
  // Unbound graph: the real semantic validator passes payloads through untouched.
  return new CandidateService(f.repo, createExtractionCandidateValidator(db));
}

describeDb("candidate governance (real PG)", () => {
  const db = useTestDb();

  it("edits revalidate, verify code-point spans and append immutable history", async () => {
    const handle = db();
    const f = await seed(handle);
    const svc = service(f, handle);

    const before = await svc.detail(f.orgId, f.alice.publicId);
    expect(before.candidate.version).toBe(1);
    expect(before.candidate.evidence).toHaveLength(1);

    // Plain edit: evidence preserved, version bumped, edit row appended.
    const edited = await svc.edit({
      orgId: f.orgId, publicId: f.alice.publicId, version: 1, editedBy: f.userId, reason: "rename",
      payload: { class: "Person", name: "Alice Edited" },
    });
    expect(edited.candidate.version).toBe(2);
    expect(edited.candidate.payload).toMatchObject({ name: "Alice Edited", class_id: null, properties: {} });
    expect(edited.candidate.evidenceIds).toEqual([f.evidenceId]);
    expect(edited.candidate.editedBy).toBe(f.userId);
    const edits = await sql<{ version: number; reason: string }>`
      select version, reason from candidate_edits where candidate_id = ${f.alice.id} order by version
    `.execute(handle);
    expect(edits.rows).toEqual([{ version: 2, reason: "rename" }]);

    // Verified span with emoji code-point offsets replaces the evidence ids.
    const span = {
      document_version_id: f.versionPublicId,
      passage_public_id: f.passagePublicId,
      passage_content_hash: sha256Hex(passageContent),
      quote: "工作😀",
      start_offset: 13,
      end_offset: 16,
    };
    const withSpan = await svc.edit({
      orgId: f.orgId, publicId: f.alice.publicId, version: 2, editedBy: f.userId,
      payload: { class: "Person", name: "Alice Edited", evidence_spans: [span] },
    });
    expect(withSpan.candidate.version).toBe(3);
    expect(withSpan.candidate.evidenceIds).toEqual([f.evidenceId]);
    expect((withSpan.candidate.payload as { evidence_spans?: unknown[] }).evidence_spans).toEqual([span]);

    // Bad offsets: 422 and nothing persisted.
    await expect(svc.edit({
      orgId: f.orgId, publicId: f.alice.publicId, version: 3, editedBy: f.userId,
      payload: {
        class: "Person", name: "Alice Edited",
        evidence_spans: [{ ...span, start_offset: 0, end_offset: 3 }],
      },
    })).rejects.toMatchObject({ code: "candidate_validation_failed", status: 422 });
    // Foreign document version: scope mismatch.
    await expect(svc.edit({
      orgId: f.orgId, publicId: f.alice.publicId, version: 3, editedBy: f.userId,
      payload: {
        class: "Person", name: "Alice Edited",
        evidence_spans: [{ ...span, document_version_id: id() }],
      },
    })).rejects.toMatchObject({ code: "candidate_validation_failed", status: 422 });
    const unchanged = await svc.detail(f.orgId, f.alice.publicId);
    expect(unchanged.candidate.version).toBe(3);
    const editCount = await sql<{ n: string }>`
      select count(*)::text as n from candidate_edits where candidate_id = ${f.alice.id}
    `.execute(handle);
    expect(editCount.rows[0]!.n).toBe("2");

    // Explicit empty spans clear evidence and stored spans.
    const cleared = await svc.edit({
      orgId: f.orgId, publicId: f.alice.publicId, version: 3, editedBy: f.userId,
      payload: { class: "Person", name: "Alice Edited", evidence_spans: [] },
    });
    expect(cleared.candidate.evidenceIds).toEqual([]);
    expect((cleared.candidate.payload as { evidence_spans?: unknown[] }).evidence_spans).toEqual([]);

    // Stale version token: 409.
    await expect(svc.edit({
      orgId: f.orgId, publicId: f.alice.publicId, version: 1, editedBy: f.userId,
      payload: { class: "Person", name: "Stale" },
    })).rejects.toMatchObject({ code: "candidate_version_conflict", status: 409 });
  });

  it("edit conflicts with a live twin payload but not a rejected one", async () => {
    const handle = db();
    const f = await seed(handle);
    const svc = service(f, handle);
    const twinPayload = { class: "Person", class_id: null, name: "Twin", properties: {} };
    const twin = await sql<{ id: string }>`
      insert into candidates (public_id, org_id, namespace_id, run_id, target_type, payload, payload_hash)
      values (
        ${id()}, ${f.orgId}, ${f.namespaceId}, ${f.run.id}, 'entity',
        ${JSON.stringify(twinPayload)}::jsonb, ${hashPayload("entity", twinPayload)}
      ) returning id
    `.execute(handle);

    await expect(svc.edit({
      orgId: f.orgId, publicId: f.alice.publicId, version: 1, editedBy: f.userId,
      payload: { class: "Person", name: "Twin" },
    })).rejects.toMatchObject({ code: "candidate_payload_conflict", status: 409 });

    await sql`update candidates set status = 'rejected' where id = ${Number(twin.rows[0]!.id)}`.execute(handle);
    // The run-scoped unique index still applies within one run; a rejected
    // twin in another run is ignored by the namespace-wide SELECT check.
    const { run: run2 } = await f.repo.createRun({
      orgId: f.orgId, namespaceId: f.namespaceId, graphId: f.graphId,
      documentId: f.run.documentId, documentVersionId: f.run.documentVersionId,
      pipelineVersion: "v1", promptVersion: "v2", createdBy: f.userId,
    });
    await sql`update candidates set run_id = ${run2.id} where id = ${Number(twin.rows[0]!.id)}`.execute(handle);
    const ok = await svc.edit({
      orgId: f.orgId, publicId: f.alice.publicId, version: 1, editedBy: f.userId,
      payload: { class: "Person", name: "Twin" },
    });
    expect(ok.candidate.version).toBe(2);
  });

  it("lists run candidates with filters and a numeric cursor", async () => {
    const handle = db();
    const f = await seed(handle);
    const svc = service(f, handle);

    const page1 = await svc.listForRun(f.orgId, f.run.publicId, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toBe(String(page1.items[1]!.id));
    const page2 = await svc.listForRun(f.orgId, f.run.publicId, {
      limit: 2, cursor: Number(page1.nextCursor),
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    expect([...page1.items, ...page2.items].map((c) => c.id)).toEqual(
      [f.alice.id, f.ghost.id, f.relation.id].sort((a, b) => a - b),
    );

    const errored = await svc.listForRun(f.orgId, f.run.publicId, { limit: 10, hasValidationErrors: true });
    expect(errored.items.map((c) => c.id)).toEqual([f.ghost.id]);
    const relations = await svc.listForRun(f.orgId, f.run.publicId, { limit: 10, targetType: "relation" });
    expect(relations.items.map((c) => c.id)).toEqual([f.relation.id]);
    const proposed = await svc.listForRun(f.orgId, f.run.publicId, { limit: 10, status: "proposed" });
    expect(proposed.items).toHaveLength(3);
    // Evidence is batch-loaded onto list items.
    expect(proposed.items.find((c) => c.id === f.alice.id)?.evidence).toHaveLength(1);
  });

  it("detail exposes publications and the reverse source lookup", async () => {
    const handle = db();
    const f = await seed(handle);
    const svc = service(f, handle);
    await f.repo.recordPublications([
      {
        candidateId: f.alice.id, targetType: "entity", targetId: 999,
        targetPublicId: "ent999", linkKind: "created", publishRecordId: null,
      },
    ]);
    const detail = await svc.detail(f.orgId, f.alice.publicId);
    expect(detail.publications).toHaveLength(1);
    expect(detail.publications[0]).toMatchObject({
      targetType: "entity", targetPublicId: "ent999", linkKind: "created", publishRecordPublicId: null,
    });

    const sources = await svc.listSourceCandidates({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity", targetPublicId: "ent999",
    });
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      candidatePublicId: f.alice.publicId, runPublicId: f.run.publicId, linkKind: "created",
    });
    // Namespace isolation: another namespace sees nothing.
    const other = await svc.listSourceCandidates({
      orgId: f.orgId, namespaceId: f.namespaceId + 1, targetType: "entity", targetPublicId: "ent999",
    });
    expect(other).toEqual([]);
  });
});
