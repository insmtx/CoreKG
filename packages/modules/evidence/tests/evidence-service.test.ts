import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createServer, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { EvidenceService } from "../src/application/evidence-service.js";
import { PostgresEvidenceRepository } from "../src/infrastructure/postgres-evidence.repository.js";
import { registerEvidenceRoutes } from "../src/interfaces/evidence.routes.js";
import type { NewEvidence } from "../src/application/ports.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `evidence_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const TOKEN = "test-internal-token";

const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("evidence", () => {
  let db: Db;
  let service: EvidenceService;
  let app: ReturnType<typeof createServer>;
  let orgId: number;
  let spaceId: number;
  let documentId: number;
  let versionId: number;

  beforeAll(async () => {
    const root = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(root);
    await destroyDb(root);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Main') returning id
    `.execute(db);
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, 'Team') returning id
    `.execute(db);
    spaceId = Number(space.rows[0]!.id);
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, space_id, title, mime_type)
      values (${pid()}, ${orgId}, ${spaceId}, 'report.txt', 'text/plain') returning id
    `.execute(db);
    documentId = Number(document.rows[0]!.id);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash, storage_uri
      ) values (${pid()}, ${orgId}, ${spaceId}, ${documentId}, 1, ${pid()}, 'file:///tmp/r')
      returning id
    `.execute(db);
    versionId = Number(version.rows[0]!.id);

    service = new EvidenceService(new PostgresEvidenceRepository(db));
    app = createServer({
      service: "evidence-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerEvidenceRoutes(app, { service, token: TOKEN });
  });

  afterAll(async () => {
    await app?.close();
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  const base = (blockId: string, content = "hello evidence"): NewEvidence => ({
    orgId,
    spaceId,
    documentId,
    documentVersionId: versionId,
    blockId,
    evidenceType: "document_passage",
    content,
  });

  it("is idempotent per locator and computes the content hash", async () => {
    const [first] = await service.createBatch([base("b1")]);
    expect(first!.contentHash).toMatch(/^[a-f0-9]{64}$/);
    const [again] = await service.createBatch([base("b1")]);
    expect(again!.id).toBe(first!.id);
    const count = await sql<{ count: string }>`
      select count(*) from evidences where block_id = 'b1'
    `.execute(db);
    expect(Number(count.rows[0]!.count)).toBe(1);
  });

  it("keeps unlocated evidence as append-only rows", async () => {
    const human: NewEvidence = {
      orgId,
      spaceId,
      evidenceType: "human_input",
      content: "typed by a person",
    };
    const [first] = await service.createBatch([human]);
    expect(first!.documentVersionId).toBeNull();
    const [second] = await service.createBatch([human]);
    expect(second!.id).not.toBe(first!.id);
  });

  it("finds evidences by link target and keeps them after invalidation", async () => {
    const [withLink] = await service.createBatch([
      {
        ...base("b2", "linked passage"),
        links: [{ targetType: "fact", targetId: 77, relation: "supports" }],
      },
    ]);
    const byFact = await service.listByTarget(orgId, "fact", 77);
    expect(byFact.map((item) => item.id)).toEqual([withLink!.id]);

    expect(await service.invalidate(orgId, spaceId, [withLink!.id])).toBe(1);
    const after = await service.get(orgId, withLink!.publicId);
    expect(after.status).toBe("invalid");
    expect(await service.invalidate(orgId, spaceId, [withLink!.id])).toBe(0);
  });

  it("flags a tampered content hash without rewriting the content", async () => {
    const [item] = await service.createBatch([base("b3", "original")]);
    await sql`update evidences set content = 'tampered' where id = ${item!.id}`.execute(db);
    const reloaded = await service.get(orgId, item!.publicId);
    expect(await service.verifyHash(reloaded)).toBe("mismatch");
    const row = await sql<{ status: string; content: string }>`
      select status, content from evidences where id = ${item!.id}
    `.execute(db);
    expect(row.rows[0]).toEqual({ status: "suspect", content: "tampered" });
  });

  it("guards the internal routes with the shared token", async () => {
    const unauthorized = await app.inject({
      method: "GET",
      url: `/internal/v3/evidences?org_id=${orgId}&target_type=fact&target_id=77`,
    });
    expect(unauthorized.statusCode).toBe(401);

    const created = await app.inject({
      method: "POST",
      url: "/internal/v3/evidences",
      headers: { "x-internal-token": TOKEN },
      payload: {
        items: [
          {
            org_id: orgId,
            space_id: spaceId,
            document_id: documentId,
            document_version_id: versionId,
            block_id: "b4",
            evidence_type: "document_passage",
            content: "via route",
            links: [{ target_type: "passage", target_id: 5 }],
          },
        ],
      },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json() as { items: { id: string; status: string }[] };
    expect(body.items[0]!.status).toBe("active");

    const list = await app.inject({
      method: "GET",
      url: `/internal/v3/evidences?org_id=${orgId}&target_type=passage&target_id=5`,
      headers: { "x-internal-token": TOKEN },
    });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { items: unknown[] }).items).toHaveLength(1);

    const invalid = await app.inject({
      method: "POST",
      url: `/internal/v3/evidences/${body.items[0]!.id}/invalidate`,
      headers: { "x-internal-token": TOKEN },
      payload: { org_id: orgId, space_id: spaceId },
    });
    expect(invalid.statusCode).toBe(200);
    expect((invalid.json() as { invalidated: number }).invalidated).toBe(1);
  });
});
