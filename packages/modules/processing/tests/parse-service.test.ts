import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  createServer,
  destroyDb,
  PostgresJobQueue,
  runMigrations,
  type Db,
  type ObjectStoragePort,
} from "@corekg/framework";
import { LocalObjectStorage } from "@corekg/integrations";
import { ParseService, type ParseTask } from "../src/application/parse-service.js";
import { PostgresProcessingRepository } from "../src/infrastructure/postgres-processing.repository.js";
import { registerParseRoutes } from "../src/interfaces/parse.routes.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `parse_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const TOKEN = "test-internal-token";

const pid = (): string => randomBytes(6).toString("hex");

const irOf = (versionId: number): unknown => ({
  ir_version: "1.0",
  document_version_id: versionId,
  metadata: {
    title: "Report",
    language: "zh-CN",
    page_count: 1,
    parser: "mineru",
    parser_version: "2.1.0",
    partial: false,
  },
  blocks: [
    {
      id: "b1",
      order: 1,
      type: "paragraph",
      text: "hello",
      location: { page: 1, bbox: [0, 0, 10, 10] },
    },
  ],
});

describe.skipIf(!url)("parse orchestration", () => {
  let db: Db;
  let storage: ObjectStoragePort;
  let storageDir: string;
  let service: ParseService;
  let orgId: number;
  let spaceId: number;
  let documentId: number;
  let versionId: number;
  let app: ReturnType<typeof createServer>;
  let firstTask: ParseTask;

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
      values (${pid()}, ${orgId}, ${spaceId}, 'report.pdf', 'application/pdf') returning id
    `.execute(db);
    documentId = Number(document.rows[0]!.id);

    storageDir = await mkdtemp(join(tmpdir(), "corekg-parse-"));
    storage = new LocalObjectStorage(storageDir);

    const stored = await storage.put({
      key: "docs/report.pdf",
      body: Buffer.from("%PDF-1.4"),
      contentType: "application/pdf",
    });
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        mime_type, storage_uri
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${documentId}, 1, ${pid()},
        'application/pdf', ${stored.uri}
      ) returning id
    `.execute(db);
    versionId = Number(version.rows[0]!.id);

    service = new ParseService({
      db,
      jobs: new PostgresJobQueue(db),
      storage,
      repository: new PostgresProcessingRepository(db),
      internalBaseUrl: "http://corekg:8080/",
    });
    app = createServer({
      service: "parse-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerParseRoutes(app, { service, token: TOKEN });
  });

  afterAll(async () => {
    await app?.close();
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
    await rm(storageDir, { recursive: true, force: true });
  });

  async function enqueue(version = versionId): Promise<void> {
    await service.enqueue({
      orgId,
      spaceId,
      versionId: version,
      mimeType: "application/pdf",
      fileName: "report.pdf",
    });
  }

  it("marks unsupported types failed without creating a job", async () => {
    const other = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        mime_type, storage_uri
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${documentId}, 2, ${pid()},
        'application/msword', 'file:///tmp/word.doc'
      ) returning id
    `.execute(db);
    const unsupportedVersion = Number(other.rows[0]!.id);

    const result = await service.enqueue({
      orgId,
      spaceId,
      versionId: unsupportedVersion,
      mimeType: "application/msword",
      fileName: "word.doc",
    });
    expect(result).toEqual({ enqueued: false, error: "unsupported application/msword" });

    const row = await sql<{ parse_status: string; parse_error: string }>`
      select parse_status, parse_error from document_versions where id = ${unsupportedVersion}
    `.execute(db);
    expect(row.rows[0]).toEqual({
      parse_status: "failed",
      parse_error: "unsupported application/msword",
    });
    const jobs = await sql<{ count: string }>`
      select count(*) from jobs where idempotency_key = ${`parse:${unsupportedVersion}`}
    `.execute(db);
    expect(Number(jobs.rows[0]!.count)).toBe(0);
  });

  it("enqueues once per version and claims a task with a download url", async () => {
    const first = await service.enqueue({
      orgId,
      spaceId,
      versionId,
      mimeType: "application/pdf",
      fileName: "report.pdf",
    });
    expect(first.enqueued).toBe(true);
    expect(first.parser).toBe("mineru");
    expect(
      (
        await service.enqueue({
          orgId,
          spaceId,
          versionId,
          mimeType: "application/pdf",
          fileName: "report.pdf",
        })
      ).enqueued,
    ).toBe(false);

    const [task] = await service.claim({ workerId: "w1", limit: 5 });
    expect(task).toBeDefined();
    expect(task!.versionId).toBe(versionId);
    expect(task!.parser).toBe("mineru");
    expect(task!.fileName).toBe("report.pdf");
    expect(task!.downloadUrl).toBe(
      `http://corekg:8080/internal/v3/pipeline/tasks/${task!.taskId}/source?worker_id=w1`,
    );
    firstTask = task!;
    expect(await service.source(task!.taskId, "w1")).toMatchObject({
      bytes: Buffer.from("%PDF-1.4"),
      mimeType: "application/pdf",
    });
    await expect(service.source(task!.taskId, "intruder")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("stores the IR, marks the version parsed and emits document.parsed once", async () => {
    await service.complete(firstTask.taskId, "w1", irOf(versionId));

    const row = await sql<{
      parse_status: string;
      ir_uri: string;
      parser_version: string;
    }>`select parse_status, ir_uri, parser_version from document_versions where id = ${versionId}`.execute(
      db,
    );
    expect(row.rows[0]!.parse_status).toBe("parsed");
    expect(row.rows[0]!.ir_uri).toMatch(/ir\.json$/);
    expect(row.rows[0]!.parser_version).toBe("mineru@2.1.0");
    const stored = await storage.get(storage.keyOf(row.rows[0]!.ir_uri));
    expect(JSON.parse(stored.toString()).document_version_id).toBe(versionId);

    // A retried callback after a lost response is a no-op, not a second event.
    await service.complete(firstTask.taskId, "w1", irOf(versionId));
    const events = await sql<{ event_type: string; payload: { ir_uri: string } }>`
      select event_type, payload from outbox_events
      where aggregate_id = ${documentId} and event_type = 'document.parsed'
    `.execute(db);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]!.payload.ir_uri).toBe(row.rows[0]!.ir_uri);
    // Legacy parse (no step coords) must stay indexable by the passage consumer.
    expect(events.rows[0]!.payload).not.toHaveProperty("run_id");
    expect(events.rows[0]!.payload).not.toHaveProperty("step_no");
  });

  it("marks a pipeline-managed parse so the passage consumer skips the legacy index", async () => {
    const next = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        mime_type, storage_uri
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${documentId}, 5, ${pid()},
        'application/pdf', 'file:///tmp/pipeline.pdf'
      ) returning id
    `.execute(db);
    const pipelineVersion = Number(next.rows[0]!.id);
    await service.enqueue({
      orgId,
      spaceId,
      versionId: pipelineVersion,
      mimeType: "application/pdf",
      fileName: "pipeline.pdf",
      runId: 42,
      stepId: 7,
      stepNo: 1,
    });
    const [task] = await service.claim({ workerId: "w4", limit: 1 });
    await service.complete(task!.taskId, "w4", irOf(pipelineVersion));

    const event = await sql<{ payload: { run_id?: string; step_no?: number } }>`
      select payload from outbox_events
      where event_type = 'document.parsed'
        and payload->>'version_id' = ${String(pipelineVersion)}
    `.execute(db);
    expect(event.rows[0]!.payload).toMatchObject({ run_id: "42", step_no: 1 });
  });

  it("marks a pipeline-managed failed parse so the passage consumer skips the legacy index", async () => {
    const next = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        mime_type, storage_uri
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${documentId}, 6, ${pid()},
        'application/pdf', 'file:///tmp/pipeline-fail.pdf'
      ) returning id
    `.execute(db);
    const pipelineVersion = Number(next.rows[0]!.id);
    await service.enqueue({
      orgId,
      spaceId,
      versionId: pipelineVersion,
      mimeType: "application/pdf",
      fileName: "pipeline-fail.pdf",
      runId: 43,
      stepId: 8,
      stepNo: 1,
    });
    const [task] = await service.claim({ workerId: "w5", limit: 1 });
    await service.fail(task!.taskId, "w5", "pipeline timeout");

    const event = await sql<{ payload: { run_id?: string; step_no?: number; error: string } }>`
      select payload from outbox_events
      where event_type = 'document.parsed_failed'
        and payload->>'version_id' = ${String(pipelineVersion)}
    `.execute(db);
    expect(event.rows[0]!.payload).toMatchObject({
      run_id: "43",
      step_no: 1,
      error: "pipeline timeout",
    });
  });

  it("rejects a malformed IR and keeps the version unparsed", async () => {
    const next = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        mime_type, storage_uri
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${documentId}, 3, ${pid()},
        'application/pdf', 'file:///tmp/bad.pdf'
      ) returning id
    `.execute(db);
    const badVersion = Number(next.rows[0]!.id);
    await enqueue(badVersion);
    const [task] = await service.claim({ workerId: "w2", limit: 1 });

    const broken = irOf(badVersion) as { blocks: { order: number }[] };
    broken.blocks[0]!.order = 7;
    await expect(service.complete(task!.taskId, "w2", broken)).rejects.toMatchObject({
      status: 422,
      code: "invalid_ir",
    });
    const row = await sql<{ parse_status: string }>`
      select parse_status from document_versions where id = ${badVersion}
    `.execute(db);
    expect(row.rows[0]!.parse_status).toBe("uploaded");
  });

  it("records a failure and emits document.parsed_failed", async () => {
    const next = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        mime_type, storage_uri
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${documentId}, 4, ${pid()},
        'application/pdf', 'file:///tmp/fail.pdf'
      ) returning id
    `.execute(db);
    const failVersion = Number(next.rows[0]!.id);
    await enqueue(failVersion);
    const [task] = await service.claim({ workerId: "w3", limit: 1 });
    await service.fail(task!.taskId, "w3", "mineru timeout");

    const row = await sql<{ parse_status: string; parse_error: string }>`
      select parse_status, parse_error from document_versions where id = ${failVersion}
    `.execute(db);
    expect(row.rows[0]).toEqual({ parse_status: "failed", parse_error: "mineru timeout" });
    const event = await sql<{ payload: { error: string } }>`
      select payload from outbox_events
      where aggregate_id = ${documentId} and event_type = 'document.parsed_failed'
        and payload->>'version_id' = ${String(failVersion)}
    `.execute(db);
    expect(event.rows[0]!.payload.error).toBe("mineru timeout");
  });

  it("guards the worker routes with the shared token", async () => {
    const denied = await app.inject({
      method: "POST",
      url: "/internal/v3/pipeline/tasks/claim",
      payload: { worker_id: "w9", limit: 1 },
    });
    expect(denied.statusCode).toBe(401);

    const claimed = await app.inject({
      method: "POST",
      url: "/internal/v3/pipeline/tasks/claim",
      headers: { "x-internal-token": TOKEN },
      payload: { worker_id: "w9", limit: 1 },
    });
    expect(claimed.statusCode).toBe(200);
  });
});
