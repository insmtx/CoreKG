import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  destroyDb,
  PostgresJobQueue,
  runMigrations,
  type Db,
  type ObjectStoragePort,
} from "@corekg/framework";
import { LocalObjectStorage } from "@corekg/integrations";
import { createExcelImporter } from "@corekg/document";
import {
  PARSE_EXCEL_QUEUE,
  createProcessingServices,
  parseCsv,
  type ProcessingServices,
} from "../src/index.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `excel_parse_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");
const WORKER = "excel-worker";

describe.skipIf(!url)("excel parse orchestration", () => {
  let db: Db;
  let storageDir: string;
  let services: ProcessingServices;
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
    const orgId = Number(org.rows[0]!.id);
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Main') returning id
    `.execute(db);
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, 'Team') returning id
    `.execute(db);
    const spaceId = Number(space.rows[0]!.id);
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, space_id, title, mime_type)
      values (${pid()}, ${orgId}, ${spaceId}, 'data.csv', 'text/csv') returning id
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        size, mime_type, storage_uri
      ) values (${pid()}, ${orgId}, ${spaceId}, ${documentId}, 1, ${pid()},
        10, 'text/csv', 'local://data.csv')
      returning id
    `.execute(db);
    versionId = Number(version.rows[0]!.id);

    storageDir = await mkdtemp(join(tmpdir(), "corekg-excel-"));
    const storage: ObjectStoragePort = new LocalObjectStorage(storageDir);
    services = createProcessingServices(db, {
      storage,
      excelImporter: createExcelImporter(db),
    });
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
    await rm(storageDir, { recursive: true, force: true });
  });

  it("queues csv on parse_excel and imports sheets on completion", async () => {
    const enqueued = await services.parse.enqueue({
      orgId: 1,
      spaceId: 1,
      versionId,
      mimeType: "text/csv",
      fileName: "data.csv",
    });
    expect(enqueued).toEqual({ enqueued: true, parser: "excel" });

    const queue = new PostgresJobQueue(db);
    const jobs = await queue.claim({
      queues: [PARSE_EXCEL_QUEUE],
      workerId: WORKER,
      limit: 1,
    });
    expect(jobs).toHaveLength(1);
    const job = jobs[0]!;
    expect(job.jobType).toBe("document.parse_excel");
    expect(job.payload).toMatchObject({ parser: "excel", documentVersionId: versionId });

    const sheets = parseCsv(Buffer.from("name,age\nalice,30\nbob,41\n"), "data.csv");
    await services.parse.completeExcel(job.publicId, WORKER, sheets);

    const version = await sql<{
      content_kind: string;
      parse_status: string;
      parser_version: string;
      index_status: string;
    }>`
      select content_kind, parse_status, parser_version, index_status
      from document_versions where id = ${versionId}
    `.execute(db);
    expect(version.rows[0]).toEqual({
      content_kind: "excel",
      parse_status: "parsed",
      parser_version: "excel@1",
      index_status: "indexed",
    });

    const sheetRows = await sql<{
      sheet_name: string;
      data_table: string;
      total_rows: string;
    }>`
      select sheet_name, data_table, total_rows from excel_sheets
      where document_version_id = ${versionId}
    `.execute(db);
    expect(sheetRows.rows).toHaveLength(1);
    expect(sheetRows.rows[0]!.sheet_name).toBe("data");
    expect(sheetRows.rows[0]!.data_table).toMatch(/^excel_data_[0-9]+$/);
    expect(sheetRows.rows[0]!.total_rows).toBe("2");

    const events = await sql<{ payload: { kind: string; sheets: unknown[] } }>`
      select payload from outbox_events where event_type = 'document.parsed'
    `.execute(db);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]!.payload.kind).toBe("excel");
    expect(events.rows[0]!.payload.sheets).toHaveLength(1);

    const jobState = await sql<{ status: string }>`
      select status from jobs where public_id = ${job.publicId}
    `.execute(db);
    expect(jobState.rows[0]!.status).toBe("succeeded");
  });

  it("is idempotent when the worker retries the completion", async () => {
    const job = await sql<{ public_id: string }>`
      select public_id from jobs where idempotency_key = ${`parse:${versionId}`}
    `.execute(db);
    const sheets = parseCsv(Buffer.from("name,age\nalice,30\n"), "data.csv");
    await services.parse.completeExcel(job.rows[0]!.public_id, WORKER, sheets);
    const rows = await sql<{ count: string }>`
      select count(*) from excel_sheets where document_version_id = ${versionId}
    `.execute(db);
    expect(rows.rows[0]!.count).toBe("1");
    const events = await sql<{ count: string }>`
      select count(*) from outbox_events where event_type = 'document.parsed'
    `.execute(db);
    expect(events.rows[0]!.count).toBe("1");
  });
});
