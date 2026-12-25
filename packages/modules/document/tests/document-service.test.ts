import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  PostgresOutboxWriter,
  createDb,
  destroyDb,
  runMigrations,
  type Db,
  type ObjectStoragePort,
} from "@corekg/framework";
import { DocumentService } from "../src/application/document-service.js";
import type { PipelineStarter } from "../src/application/ports.js";
import { PostgresDocumentRepository } from "../src/infrastructure/postgres-document.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `docservice_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("document service", () => {
  let db: Db;
  let orgId: number;
  let namespaceId: number;
  let repo: PostgresDocumentRepository;
  let clock: Date;
  const started: Parameters<PipelineStarter["start"]>[0][] = [];
  const runsByKey = new Map<string, { runPublicId: string; runId: number }>();
  let nextRun = 1;
  const starter: PipelineStarter = {
    start: async (input) => {
      started.push(input);
      const key = `${input.versionId}:${input.idempotencyKey ?? ""}`;
      const existing = runsByKey.get(key);
      if (existing !== undefined) {
        return existing;
      }
      const run = { runPublicId: `run-${nextRun}`, runId: nextRun };
      nextRun += 1;
      runsByKey.set(key, run);
      return run;
    },
  };

  const storage: ObjectStoragePort = {
    put: async ({ key, body }) => ({ uri: `file://${key}`, size: body.byteLength }),
    get: async () => Buffer.alloc(0),
    delete: async () => {},
    signedUrl: async (key) => `file://${key}`,
    keyOf: (uri) => uri.replace(/^file:\/\//, ""),
  };

  const service = (
    versionRestorer?: { restore: (input: { versionId: number; actorId: number }) => Promise<void> },
  ): DocumentService =>
    new DocumentService({
      db,
      repository: repo,
      storage,
      outbox: new PostgresOutboxWriter(),
      pipelineStarter: starter,
      now: () => clock,
      ...(versionRestorer === undefined ? {} : { versionRestorer }),
    });

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const namespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Team') returning id
    `.execute(db);
    namespaceId = Number(namespace.rows[0]!.id);
    repo = new PostgresDocumentRepository(db);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  const upload = (title: string, body: string, parentId: number | null = null) => ({
    orgId,
    namespaceId: namespaceId,
    actorId: 0,
    parentId,
    title,
    fileName: title,
    mimeType: "text/plain",
    body: Buffer.from(body),
  });

  it("creates a document, node, audit and outbox event, then enqueues parse", async () => {
    clock = new Date();
    started.length = 0;
    const result = await service().create(upload("report.txt", "hello"));
    expect(result.created).toBe(true);
    expect(result.version.versionNo).toBe(1);
    expect(result.document.currentVersionId).toBeNull();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      versionId: result.version.id,
      origin: "initial",
      idempotencyKey: "initial",
    });
    expect(result.runId).toBeDefined();

    const node = await sql<{ id: string }>`
      select id from document_nodes where document_id = ${result.document.id}
    `.execute(db);
    expect(node.rows).toHaveLength(1);
    const audit = await sql<{
      action: string;
      namespace_id: string | null;
    }>`
      select action, namespace_id from audit_logs where resource_id = ${result.document.id}
    `.execute(db);
    expect(audit.rows).toEqual([
      { action: "document.upload", namespace_id: String(namespaceId) },
    ]);
    const outbox = await sql<{
      event_type: string;
      namespace_id: string | null;
    }>`
      select event_type, namespace_id from outbox_events
      where aggregate_id = ${String(result.document.id)}
    `.execute(db);
    expect(outbox.rows).toEqual([
      { event_type: "document.uploaded", namespace_id: String(namespaceId) },
    ]);
  });

  it("deduplicates the same bytes and appends a new version otherwise", async () => {
    started.length = 0;
    const first = await service().create(upload("notes.txt", "same"));
    const again = await service().create(upload("notes.txt", "same"));
    expect(again.created).toBe(false);
    expect(again.version.id).toBe(first.version.id);

    const second = await service().create(upload("notes.txt", "changed"));
    expect(second.created).toBe(true);
    expect(second.version.versionNo).toBe(2);
    expect(second.document.currentVersionId).toBeNull();
    expect(started).toHaveLength(2);
    expect(started[1]).toMatchObject({
      versionId: second.version.id,
      origin: "initial",
      idempotencyKey: "initial",
    });
    expect(
      (await sql<{ event_type: string }>`
        select event_type from outbox_events
        where aggregate_id = ${String(first.document.id)} order by id
      `.execute(db)).rows.map((row) => row.event_type),
    ).toEqual(["document.uploaded", "document.version_created"]);
  });

  it("switches current only for an indexed version and supersedes the old one", async () => {
    const first = await service().create(upload("switch.txt", "v1"));
    const second = await service().create(upload("switch.txt", "v2"));
    await expect(
      service().switchCurrent(orgId, namespaceId, 0, first.document.publicId, 2),
    ).rejects.toMatchObject({ status: 409 });

    await sql`
      update document_versions
      set parse_status = 'parsed', index_status = 'indexed'
      where document_id = ${first.document.id}
    `.execute(db);
    await service().switchCurrent(orgId, namespaceId, 0, first.document.publicId, 1);
    const afterFirst = await sql<{ current_version_id: string }>`
      select current_version_id from documents where id = ${first.document.id}
    `.execute(db);
    expect(Number(afterFirst.rows[0]!.current_version_id)).toBe(first.version.id);

    // A superseded version is rebuilt by the restorer before it becomes current.
    const restored: number[] = [];
    const restoring = service({
      restore: async ({ versionId }) => {
        restored.push(versionId);
        await service().switchCurrentVersion({
          orgId,
          namespaceId,
          actorId: 0,
          documentId: first.document.id,
          versionId,
          embeddingProfileId: null,
          allowSuperseded: true,
        });
      },
    });
    const switched = await restoring.switchCurrent(
      orgId,
      namespaceId,
      0,
      second.document.publicId,
      2,
    );
    expect(restored).toEqual([second.version.id]);
    expect(switched.document.currentVersionId).toBe(second.version.id);
    const versions = await sql<{ id: string; status: string }>`
      select id, status from document_versions
      where document_id = ${first.document.id} order by version_no
    `.execute(db);
    expect(versions.rows.map((row) => row.status)).toEqual(["superseded", "active"]);
  });

  it("sets index status and switches versions with the embedding profile", async () => {
    const created = await service().create(upload("indexed.txt", "searchable"));
    const before = await sql<{ index_status: string }>`
      select index_status from document_versions where id = ${created.version.id}
    `.execute(db);
    expect(before.rows[0]!.index_status).toBe("pending");

    await service().setIndexStatus({ versionId: created.version.id, status: "indexed" });
    const switched = await service().switchCurrentVersion({
      orgId,
      namespaceId: namespaceId,
      actorId: 0,
      documentId: created.document.id,
      versionId: created.version.id,
      embeddingProfileId: null,
    });
    expect(switched.previousVersionId).toBeNull();

    const event = await sql<{ payload: { embedding_profile_id: unknown } }>`
      select payload from outbox_events
      where aggregate_id = ${String(created.document.id)} and event_type = 'index.switched'
    `.execute(db);
    expect(event.rows[0]!.payload.embedding_profile_id).toBeNull();

    const other = await service().create(upload("other.txt", "other"));
    await service().setIndexStatus({ versionId: other.version.id, status: "indexed" });
    await expect(
      service().switchCurrentVersion({
        orgId,
        namespaceId: namespaceId,
        actorId: 0,
        documentId: created.document.id,
        versionId: other.version.id,
        embeddingProfileId: 1,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("reparses by resetting version state and starting an idempotent reparse run", async () => {
    started.length = 0;
    const created = await service().create(upload("reparse.txt", "retry me"));
    await sql`
      update document_versions set
        parse_status = 'failed', parse_error = 'boom', parse_started_at = now(),
        parse_duration_ms = 1234, index_status = 'failed', index_error = 'index boom',
        index_duration_ms = 567
      where id = ${created.version.id}
    `.execute(db);

    const first = await service().reparse({
      orgId,
      namespaceId,
      actorId: 0,
      publicId: created.document.publicId,
      idempotencyKey: "r1",
    });
    expect(first.versionPublicId).toBe(created.version.publicId);
    expect(first.runId).toBeDefined();
    expect(started[started.length - 1]).toMatchObject({
      versionId: created.version.id,
      origin: "reparse",
      idempotencyKey: "r1",
    });
    const reset = await sql<{
      parse_status: string;
      parse_error: string;
      parse_started_at: Date | null;
      parse_duration_ms: string;
      index_status: string;
      index_error: string;
      index_duration_ms: string;
    }>`
      select parse_status, parse_error, parse_started_at, parse_duration_ms,
        index_status, index_error, index_duration_ms
      from document_versions where id = ${created.version.id}
    `.execute(db);
    expect(reset.rows[0]).toMatchObject({
      parse_status: "uploaded",
      parse_error: "",
      parse_started_at: null,
      parse_duration_ms: "0",
      index_status: "pending",
      index_error: "",
      index_duration_ms: "0",
    });
    const audit = await sql<{ after: { run_id?: string } }>`
      select "after" from audit_logs
      where action = 'document.reparse' and resource_id = ${created.document.id}
      order by id desc limit 1
    `.execute(db);
    expect(audit.rows[0]!.after.run_id).toBe(first.runId);

    const same = await service().reparse({
      orgId,
      namespaceId,
      actorId: 0,
      publicId: created.document.publicId,
      idempotencyKey: "r1",
    });
    expect(same.runId).toBe(first.runId);

    const next = await service().reparse({
      orgId,
      namespaceId,
      actorId: 0,
      publicId: created.document.publicId,
      idempotencyKey: "r2",
    });
    expect(next.runId).not.toBe(first.runId);
  });

  it("soft deletes idempotently and invalidates evidences", async () => {
    const created = await service().create(upload("delete.txt", "bye"));
    await sql`
      insert into evidences (
        public_id, org_id, namespace_id, document_id, document_version_id, block_id,
        evidence_type, content, content_hash
      ) values (
        ${pid()}, ${orgId}, ${namespaceId}, ${created.document.id}, ${created.version.id},
        'b1', 'document_passage', 'bye', ${pid()}
      )
    `.execute(db);

    await service().softDelete(orgId, namespaceId, 0, created.document.publicId);

    const evidence = await sql<{ status: string }>`
      select status from evidences where document_id = ${created.document.id}
    `.execute(db);
    expect(evidence.rows.map((row) => row.status)).toEqual(["invalid"]);
    const deletedEvents = await sql`
      select id from outbox_events
      where aggregate_id = ${String(created.document.id)} and event_type = 'document.deleted'
    `.execute(db);
    expect(deletedEvents.rows).toHaveLength(1);
    await expect(
      service().get(orgId, namespaceId, created.document.publicId),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("enforces the purge window, requires a reason to force, and audits storage uris", async () => {
    started.length = 0;
    const created = await service().create(upload("purge.txt", "gone"));
    clock = new Date("2026-12-04T12:00:00Z");
    await service().softDelete(orgId, namespaceId, 0, created.document.publicId);

    await expect(
      service().purge({
        orgId,
        namespaceId: namespaceId,
        actorId: 0,
        publicId: created.document.publicId,
      }),
    ).rejects.toBeInstanceOf(AppError);

    clock = new Date("2026-12-05T12:00:00Z");
    await expect(
      service().purge({
        orgId,
        namespaceId: namespaceId,
        actorId: 0,
        publicId: created.document.publicId,
        force: true,
      }),
    ).rejects.toMatchObject({ status: 400 });

    const uris = await repo.storageUris(created.document.id);
    await service().purge({
      orgId,
      namespaceId: namespaceId,
      actorId: 0,
      publicId: created.document.publicId,
      force: true,
      reason: "gdpr request",
    });

    const audit = await sql<{ before: { storage_uris: string[] } }>`
      select "before" from audit_logs
      where action = 'document.purge' and resource_id = ${created.document.id}
    `.execute(db);
    expect(audit.rows[0]!.before.storage_uris).toEqual(uris);
    const documents = await sql<{ count: string }>`
      select count(*) from documents where id = ${created.document.id}
    `.execute(db);
    expect(Number(documents.rows[0]!.count)).toBe(0);
    for (const table of ["document_versions", "document_nodes", "evidences"]) {
      const remaining = await sql<{ count: string }>`
        select count(*) from ${sql.table(table)} where document_id = ${created.document.id}
      `.execute(db);
      expect(Number(remaining.rows[0]!.count)).toBe(0);
    }
    const purged = await sql`
      select id from outbox_events
      where aggregate_id = ${String(created.document.id)} and event_type = 'document.purged'
    `.execute(db);
    expect(purged.rows).toHaveLength(1);
  });

  it("handles the directory tree and rejects duplicate names and cycles", async () => {
    const root = await service().createNode({
      orgId,
      namespaceId: namespaceId,
      actorId: 0,
      name: "Root",
      isDir: true,
    });
    const child = await service().createNode({
      orgId,
      namespaceId: namespaceId,
      actorId: 0,
      parentPublicId: root.publicId,
      name: "Child",
      isDir: true,
    });
    await expect(
      service().createNode({
        orgId,
        namespaceId: namespaceId,
        actorId: 0,
        parentPublicId: root.publicId,
        name: "Child",
        isDir: true,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service().moveNode({
        orgId,
        namespaceId: namespaceId,
        actorId: 0,
        publicId: root.publicId,
        parentPublicId: child.publicId,
      }),
    ).rejects.toMatchObject({ status: 409 });

    const tree = await service().tree(orgId, namespaceId);
    expect(tree.map((node) => node.name)).toContain("Root");
  });
});
