import { mkdtemp, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { ARTIFACTS, documentIrSchema, type DocumentIr, type EventEnvelope } from "@corekg/contracts";
import {
  PostgresOutboxWriter,
  createDb,
  createPluginCatalog,
  destroyDb,
  runMigrations,
  type Db,
  type OutboxWriter,
  type PluginManifest,
} from "@corekg/framework";
import { LocalObjectStorage } from "@corekg/integrations";
import { createPassageEvidenceWriter } from "@corekg/evidence";
import type { ModelGatewayService } from "@corekg/model-gateway";
import { DocumentService, PostgresDocumentRepository } from "@corekg/document";
import { createPipelineRuntime, type PipelineRuntime } from "@corekg/pipeline";
import { PassageService } from "../src/application/passage-service.js";
import { PostgresPassageRepository } from "../src/infrastructure/postgres-passage.repository.js";
import { createPassageList } from "../src/infrastructure/postgres-passage-list.js";
import { PostgresPassageSearch } from "../src/infrastructure/postgres-passage-search.js";
import { passageIndexManifest, passagePublishManifest, excelPublishManifest } from "../src/index.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `passage_staged_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

/** Matches the production parser-router contract without pulling the processing module. */
const parserRouterManifest: PluginManifest = {
  key: "parser-router",
  version: "1.0.0",
  kinds: ["parser"],
  configSchema: z.strictObject({
    chain: z.array(z.enum(["mineru", "plaintext", "excel", "docx", "pptx", "html"])).min(1),
  }),
  inputs: [ARTIFACTS.documentVersion],
  outputs: [ARTIFACTS.ir],
  supports: ["text", "excel"],
  stage: true,
  defaultEnabled: true,
};

/** Fails one event type inside the publish transaction; everything else delegates. */
class FailingOutbox implements OutboxWriter {
  constructor(
    private readonly inner: PostgresOutboxWriter,
    private readonly failOn: EventEnvelope["event_type"],
  ) {}
  async append(trx: Parameters<OutboxWriter["append"]>[0], event: EventEnvelope): Promise<void> {
    if (event.event_type === this.failOn) {
      throw new Error("outbox_down");
    }
    await this.inner.append(trx, event);
  }
}

describe.skipIf(!url)("staged publish fencing and failure isolation", () => {
  let db: Db;
  let orgId: number;
  let namespaceId: number;
  let storage: LocalObjectStorage;
  let storageDir: string;
  let runtime: PipelineRuntime;

  const gateway = {
    primaryProfile: async () => undefined,
    profile: async () => undefined,
    embed: async ({ texts }: { texts: string[] }) => ({
      vectors: texts.map(() => []),
      failedIndices: [],
    }),
  } as unknown as ModelGatewayService;

  const documents = (outbox: OutboxWriter = new PostgresOutboxWriter()): DocumentService =>
    new DocumentService({
      db,
      repository: new PostgresDocumentRepository(db),
      storage,
      outbox,
      pipelineStarter: { start: async () => ({ runPublicId: "run-test", runId: 1 }) },
    });

  const passages = (outbox: OutboxWriter = new PostgresOutboxWriter()): PassageService =>
    new PassageService({
      db,
      storage,
      repository: new PostgresPassageRepository(db),
      outbox,
      documents: documents(outbox),
      gateway,
      evidence: createPassageEvidenceWriter(db),
    });

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema},public`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    storageDir = await mkdtemp(join(tmpdir(), "passage-staged-"));
    storage = new LocalObjectStorage(storageDir);
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const namespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${pid()}, ${orgId}, 'Team') returning id
    `.execute(db);
    namespaceId = Number(namespace.rows[0]!.id);
    runtime = createPipelineRuntime({
      db,
      catalog: createPluginCatalog([
        parserRouterManifest,
        passageIndexManifest,
        passagePublishManifest,
        excelPublishManifest,
      ]),
    });
  }, 60_000);

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
    if (storageDir !== undefined) {
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  function irOf(versionId: number, label: string): DocumentIr {
    return documentIrSchema.parse({
      ir_version: "1.0",
      document_version_id: versionId,
      metadata: {
        title: label,
        language: "zh",
        page_count: 1,
        parser: "test",
        parser_version: "1",
        partial: false,
      },
      blocks: [
        {
          id: "b1",
          order: 1,
          type: "heading",
          level: 1,
          text: `${label} expenses`,
          location: { page: 1, bbox: [0, 0, 10, 10] },
        },
        {
          id: "b2",
          order: 2,
          type: "paragraph",
          text: `${label} reimbursement policy text`,
          location: { page: 1, bbox: [0, 10, 10, 20] },
        },
      ],
    });
  }

  async function createParsedVersion(title: string): Promise<{ documentId: number; versionId: number; irUri: string }> {
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, namespace_id, title, mime_type)
      values (${pid()}, ${orgId}, ${namespaceId}, ${title}, 'text/plain') returning id
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no, content_hash,
        storage_uri, mime_type, content_kind
      ) values (
        ${pid()}, ${orgId}, ${namespaceId}, ${documentId}, 1, ${pid()},
        'file:///tmp/source.txt', 'text/plain', 'text'
      ) returning id
    `.execute(db);
    const versionId = Number(version.rows[0]!.id);
    const stored = await storage.put({
      key: `${schema}/${title}-${versionId}.json`,
      body: Buffer.from(JSON.stringify(irOf(versionId, title))),
      contentType: "application/json",
    });
    await sql`
      update document_versions
      set ir_uri = ${stored.uri}, parse_status = 'parsed', status = 'active'
      where id = ${versionId}
    `.execute(db);
    return { documentId, versionId, irUri: stored.uri };
  }

  function startInput(ids: { documentId: number; versionId: number }) {
    return {
      orgId,
      namespaceId,
      documentId: ids.documentId,
      versionId: ids.versionId,
      mimeType: "text/plain",
      fileName: "a.txt",
      contentKind: "text" as const,
    };
  }

  /** Reparse resets parse/index state; simulate the parser finishing again. */
  async function markParsed(versionId: number): Promise<void> {
    await sql`
      update document_versions set parse_status = 'parsed', parse_error = ''
      where id = ${versionId}
    `.execute(db);
  }

  async function versionState(versionId: number, documentId: number) {
    const row = await sql<{
      index_status: string;
      published_run_id: string | null;
      current_version_id: string | null;
      pipeline_generation: string;
      parse_status: string;
    }>`
      select v.index_status, v.published_run_id, v.pipeline_generation, v.parse_status,
             d.current_version_id
      from document_versions v join documents d on d.id = ${documentId}
      where v.id = ${versionId}
    `.execute(db);
    return row.rows[0]!;
  }

  async function passageRows(versionId: number) {
    const rows = await sql<{ id: string; public_id: string; status: string; run_id: string | null; content: string }>`
      select id, public_id, status, run_id, content from passages
      where document_version_id = ${versionId} order by id
    `.execute(db);
    return rows.rows;
  }

  async function evidenceRows(versionId: number) {
    const rows = await sql<{ passage_id: string; status: string; content: string }>`
      select passage_id, status, content from evidences
      where document_version_id = ${versionId} and evidence_type = 'document_passage'
      order by id
    `.execute(db);
    return rows.rows;
  }

  async function chunkRows(versionId: number) {
    const rows = await sql<{ id: string; status: string; run_id: string | null }>`
      select id, status, run_id from chunks where document_version_id = ${versionId} order by id
    `.execute(db);
    return rows.rows;
  }

  async function documentEvents(documentId: number) {
    const rows = await sql<{ event_type: string; payload: Record<string, unknown> }>`
      select event_type, payload from outbox_events
      where aggregate_id = ${String(documentId)}
        and event_type in ('document.published', 'passage.created', 'passage.invalidated', 'index.switched')
      order by id
    `.execute(db);
    return rows.rows;
  }

  async function visiblePassages(versionId: number) {
    const page = await createPassageList(db).listByVersion({ orgId, namespaceId, versionId, limit: 50 });
    const hits = await new PostgresPassageSearch(db).keyword({
      orgId,
      namespaceIds: [namespaceId],
      deniedDocumentIds: [],
      subjectIds: [],
      query: "reimbursement",
      limit: 50,
      profileId: null,
    });
    return {
      list: page.items.map((item) => ({ publicId: item.publicId, content: item.content })),
      hits: hits
        .filter((hit) => hit.documentVersionId === versionId)
        .map((hit) => ({ passageId: hit.passageId, content: hit.content })),
    };
  }

  it("concurrent reparses: the old run stays invisible and only the latest generation publishes", async () => {
    const ids = await createParsedVersion("race");
    const initial = await runtime.orchestrator.start({ ...startInput(ids), origin: "initial" });
    const [a, b] = await Promise.all([
      runtime.orchestrator.start({ ...startInput(ids), origin: "reparse", idempotencyKey: "race-a" }),
      runtime.orchestrator.start({ ...startInput(ids), origin: "reparse", idempotencyKey: "race-b" }),
    ]);
    expect(a.id).not.toBe(b.id);
    const winner = (await runtime.repository.findRunById(a.id))!.status === "running"
      ? (await runtime.repository.findRunById(a.id))!
      : (await runtime.repository.findRunById(b.id))!;
    const loserId = winner.id === a.id ? b.id : a.id;
    const loser = (await runtime.repository.findRunById(loserId))!;
    expect(winner.status).toBe("running");
    expect(loser.status).toBe("canceled");
    expect(loser.error).toBe(`superseded_by:${winner.publicId}`);
    expect(winner.fenceToken).toBe(3);
    expect((await runtime.repository.findRunById(initial.id))!.status).toBe("canceled");
    await markParsed(ids.versionId);

    // The canceled run's worker is still in flight: its index only writes staged rows.
    const builtLoser = await passages().buildVersion({ versionId: ids.versionId, publish: false, runId: loser.id });
    expect(builtLoser.passageCount).toBeGreaterThan(0);
    for (const row of await passageRows(ids.versionId)) {
      expect(row.status).toBe("staged");
      expect(Number(row.run_id)).toBe(loser.id);
    }
    expect(await new PostgresPassageRepository(db).countPassages(ids.versionId)).toBe(0);
    expect(await visiblePassages(ids.versionId)).toEqual({ list: [], hits: [] });
    let state = await versionState(ids.versionId, ids.documentId);
    expect(state.index_status).toBe("pending");
    expect(state.current_version_id).toBeNull();
    expect(state.published_run_id).toBeNull();
    expect(await evidenceRows(ids.versionId)).toEqual([]);
    expect(await documentEvents(ids.documentId)).toEqual([]);

    // Its publish is fenced out without touching any public state.
    await expect(
      passages().publishVersion({
        versionId: ids.versionId,
        pipeline: { runId: loser.id, stepNo: 3, attemptNo: 1 },
      }),
    ).rejects.toMatchObject({ code: "run_superseded" });
    state = await versionState(ids.versionId, ids.documentId);
    expect(state.index_status).toBe("pending");
    expect(state.current_version_id).toBeNull();
    expect(state.published_run_id).toBeNull();
    expect(await evidenceRows(ids.versionId)).toEqual([]);
    expect(await documentEvents(ids.documentId)).toEqual([]);

    // The latest run indexes and publishes; active results belong to it alone.
    const builtWinner = await passages().buildVersion({ versionId: ids.versionId, publish: false, runId: winner.id });
    expect(builtWinner.passageCount).toBeGreaterThan(0);
    await passages().publishVersion({
      versionId: ids.versionId,
      actorId: 7,
      pipeline: { runId: winner.id, stepNo: 3, attemptNo: 1 },
    });
    state = await versionState(ids.versionId, ids.documentId);
    expect(state.index_status).toBe("indexed");
    expect(Number(state.current_version_id)).toBe(ids.versionId);
    expect(Number(state.published_run_id)).toBe(winner.id);
    const rows = await passageRows(ids.versionId);
    const winnerIds = new Set(
      rows.filter((row) => Number(row.run_id) === winner.id).map((row) => Number(row.id)),
    );
    for (const row of rows) {
      expect(row.status).toBe(Number(row.run_id) === winner.id ? "active" : "invalid");
    }
    const visible = await visiblePassages(ids.versionId);
    expect(visible.list.length).toBe(builtWinner.passageCount);
    expect(visible.hits.length).toBeGreaterThan(0);
    for (const hit of visible.hits) {
      expect(winnerIds.has(hit.passageId)).toBe(true);
    }
    const evidence = await evidenceRows(ids.versionId);
    expect(evidence.length).toBe(builtWinner.passageCount);
    for (const row of evidence) {
      expect(row.status).toBe("active");
      expect(winnerIds.has(Number(row.passage_id))).toBe(true);
    }
    const events = await documentEvents(ids.documentId);
    const published = events.filter((event) => event.event_type === "document.published");
    expect(published).toHaveLength(1);
    expect(published[0]!.payload).toMatchObject({ run_id: String(winner.id) });

    // Drive the winner's orchestrator steps to completion on the real ledger.
    const steps = await runtime.repository.findSteps(winner.id);
    await runtime.orchestrator.handleCompleted({
      run_id: String(winner.id),
      step_id: String(steps[0]!.id),
      step_no: 1,
      attempt_no: 1,
      artifacts: [{
        key: "ir", type: "corekg.document.ir", schema_version: "1.0", cardinality: "one",
        value: { ir_uri: ids.irUri },
      }],
    });
    await runtime.orchestrator.handleCompleted({
      run_id: String(winner.id),
      step_id: String(steps[1]!.id),
      step_no: 2,
      attempt_no: 1,
      artifacts: [{
        key: "passages", type: "corekg.passages", schema_version: "1.0", cardinality: "one",
        value: {
          version_id: String(ids.versionId),
          passage_count: builtWinner.passageCount,
          chunk_count: builtWinner.chunkCount,
        },
      }],
    });
    await runtime.orchestrator.handleCompleted({
      run_id: String(winner.id),
      step_id: String(steps[2]!.id),
      step_no: 3,
      attempt_no: 1,
      artifacts: [{
        key: "published_version", type: "corekg.document.publication", schema_version: "1.0", cardinality: "one",
        value: { version_id: String(ids.versionId), run_id: String(winner.id) },
      }],
    });
    expect((await runtime.repository.findRunById(winner.id))!.status).toBe("succeeded");
    expect((await runtime.repository.findRunById(loser.id))!.status).toBe("canceled");
    expect((await runtime.repository.findArtifacts(winner.id)).map((entry) => entry.key)).toEqual([
      "document_version",
      "ir",
      "passages",
      "published_version",
    ]);
  });

  it("a late old-run publish after the new run published changes nothing", async () => {
    const ids = await createParsedVersion("late");
    const oldRun = await runtime.orchestrator.start({ ...startInput(ids), origin: "reparse", idempotencyKey: "late-a" });
    await markParsed(ids.versionId);
    const builtOld = await passages().buildVersion({ versionId: ids.versionId, publish: false, runId: oldRun.id });
    expect(builtOld.passageCount).toBeGreaterThan(0);
    const newRun = await runtime.orchestrator.start({ ...startInput(ids), origin: "reparse", idempotencyKey: "late-b" });
    await markParsed(ids.versionId);
    const built = await passages().buildVersion({ versionId: ids.versionId, publish: false, runId: newRun.id });
    await passages().publishVersion({
      versionId: ids.versionId,
      pipeline: { runId: newRun.id, stepNo: 3, attemptNo: 1 },
    });

    const stateBefore = await versionState(ids.versionId, ids.documentId);
    const rowsBefore = await passageRows(ids.versionId);
    const evidenceBefore = await evidenceRows(ids.versionId);
    const chunksBefore = await chunkRows(ids.versionId);
    const visibleBefore = await visiblePassages(ids.versionId);
    const eventsBefore = await documentEvents(ids.documentId);
    expect(Number(stateBefore.published_run_id)).toBe(newRun.id);
    expect(visibleBefore.list.length).toBe(built.passageCount);

    // Late publish while canceled, and again with the worker still "running".
    await expect(
      passages().publishVersion({
        versionId: ids.versionId,
        pipeline: { runId: oldRun.id, stepNo: 3, attemptNo: 1 },
      }),
    ).rejects.toMatchObject({ code: "run_superseded" });
    await sql`update pipeline_runs set status = 'running', finished_at = null where id = ${oldRun.id}`.execute(db);
    await expect(
      passages().publishVersion({
        versionId: ids.versionId,
        pipeline: { runId: oldRun.id, stepNo: 3, attemptNo: 1 },
      }),
    ).rejects.toMatchObject({ code: "run_superseded" });

    expect(await versionState(ids.versionId, ids.documentId)).toEqual(stateBefore);
    expect(await passageRows(ids.versionId)).toEqual(rowsBefore);
    expect(await evidenceRows(ids.versionId)).toEqual(evidenceBefore);
    expect(await chunkRows(ids.versionId)).toEqual(chunksBefore);
    expect(await visiblePassages(ids.versionId)).toEqual(visibleBefore);
    expect(await documentEvents(ids.documentId)).toEqual(eventsBefore);
    for (const row of await passageRows(ids.versionId)) {
      if (Number(row.run_id) === oldRun.id) {
        expect(row.status).toBe("invalid");
      }
    }
  });

  it("a fence-failed publish after reparse reset keeps the published version serving", async () => {
    const ids = await createParsedVersion("fence-fail");
    const runA = await runtime.orchestrator.start({ ...startInput(ids), origin: "reparse", idempotencyKey: "fence-fail-a" });
    await markParsed(ids.versionId);
    const builtA = await passages().buildVersion({ versionId: ids.versionId, publish: false, runId: runA.id });
    expect(builtA.passageCount).toBeGreaterThan(0);
    await passages().publishVersion({
      versionId: ids.versionId,
      pipeline: { runId: runA.id, stepNo: 3, attemptNo: 1 },
    });
    expect(Number((await versionState(ids.versionId, ids.documentId)).published_run_id)).toBe(runA.id);

    // A newer reparse resets parse/index state; its publish must fail until parsed.
    const runB = await runtime.orchestrator.start({ ...startInput(ids), origin: "reparse", idempotencyKey: "fence-fail-b" });
    const stateBefore = await versionState(ids.versionId, ids.documentId);
    expect(stateBefore.parse_status).toBe("uploaded");
    expect(stateBefore.index_status).toBe("pending");
    const rowsBefore = await passageRows(ids.versionId);
    const evidenceBefore = await evidenceRows(ids.versionId);
    const visibleBefore = await visiblePassages(ids.versionId);
    const eventsBefore = await documentEvents(ids.documentId);
    expect(Number(stateBefore.published_run_id)).toBe(runA.id);
    expect(Number(stateBefore.current_version_id)).toBe(ids.versionId);

    await expect(
      passages().publishVersion({
        versionId: ids.versionId,
        pipeline: { runId: runB.id, stepNo: 3, attemptNo: 1 },
      }),
    ).rejects.toMatchObject({ code: "run_superseded" });

    expect(await versionState(ids.versionId, ids.documentId)).toEqual(stateBefore);
    expect(await passageRows(ids.versionId)).toEqual(rowsBefore);
    expect(await evidenceRows(ids.versionId)).toEqual(evidenceBefore);
    expect(await visiblePassages(ids.versionId)).toEqual(visibleBefore);
    expect(await documentEvents(ids.documentId)).toEqual(eventsBefore);
    expect((await passageRows(ids.versionId)).every((row) => Number(row.run_id) === runA.id)).toBe(true);
  });

  it("rolls back the whole publish atomically when the switch transaction fails", async () => {
    const ids = await createParsedVersion("atomic-fail");
    const runA = await runtime.orchestrator.start({ ...startInput(ids), origin: "reparse", idempotencyKey: "atomic-fail-a" });
    await markParsed(ids.versionId);
    const builtA = await passages().buildVersion({ versionId: ids.versionId, publish: false, runId: runA.id });
    expect(builtA.passageCount).toBeGreaterThan(0);
    await passages().publishVersion({
      versionId: ids.versionId,
      pipeline: { runId: runA.id, stepNo: 3, attemptNo: 1 },
    });
    const runB = await runtime.orchestrator.start({ ...startInput(ids), origin: "reparse", idempotencyKey: "atomic-fail-b" });
    await markParsed(ids.versionId);
    await passages().buildVersion({ versionId: ids.versionId, publish: false, runId: runB.id });

    const stateBefore = await versionState(ids.versionId, ids.documentId);
    const rowsBefore = await passageRows(ids.versionId);
    const evidenceBefore = await evidenceRows(ids.versionId);
    const chunksBefore = await chunkRows(ids.versionId);
    const visibleBefore = await visiblePassages(ids.versionId);
    const eventsBefore = await documentEvents(ids.documentId);
    expect(Number(stateBefore.published_run_id)).toBe(runA.id);

    // The switch fails after fence/activation/evidence/markPublished ran in the trx.
    const failing = new FailingOutbox(new PostgresOutboxWriter(), "index.switched");
    await expect(
      passages(failing).publishVersion({
        versionId: ids.versionId,
        pipeline: { runId: runB.id, stepNo: 3, attemptNo: 1 },
      }),
    ).rejects.toThrow("outbox_down");

    expect(await versionState(ids.versionId, ids.documentId)).toEqual(stateBefore);
    expect(await passageRows(ids.versionId)).toEqual(rowsBefore);
    expect(await evidenceRows(ids.versionId)).toEqual(evidenceBefore);
    expect(await chunkRows(ids.versionId)).toEqual(chunksBefore);
    expect(await visiblePassages(ids.versionId)).toEqual(visibleBefore);
    expect(await documentEvents(ids.documentId)).toEqual(eventsBefore);
    for (const row of await passageRows(ids.versionId)) {
      expect(row.status).toBe(Number(row.run_id) === runA.id ? "active" : "staged");
    }

    // The failed attempt left no poison: the same run publishes cleanly afterwards.
    await passages().publishVersion({
      versionId: ids.versionId,
      pipeline: { runId: runB.id, stepNo: 3, attemptNo: 1 },
    });
    const stateAfter = await versionState(ids.versionId, ids.documentId);
    expect(Number(stateAfter.published_run_id)).toBe(runB.id);
    expect(stateAfter.index_status).toBe("indexed");
    for (const row of await passageRows(ids.versionId)) {
      expect(row.status).toBe(Number(row.run_id) === runB.id ? "active" : "invalid");
    }
    const eventsAfter = await documentEvents(ids.documentId);
    const publishedAfter = eventsAfter.filter((event) => event.event_type === "document.published");
    expect(publishedAfter).toHaveLength(2);
    expect(publishedAfter[1]!.payload).toMatchObject({
      document_id: String(ids.documentId),
      version_id: String(ids.versionId),
      run_id: String(runB.id),
    });
  });
});
