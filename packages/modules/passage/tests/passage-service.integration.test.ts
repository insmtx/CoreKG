import { mkdtemp, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documentIrSchema, parseEvent, type DocumentIr } from "@corekg/contracts";
import {
  ExternalOperationService,
  ExternalOperationUnknownError,
  PostgresOutboxWriter,
  createDb,
  destroyDb,
  runMigrations,
  withTransaction,
  type Db,
} from "@corekg/framework";
import { LocalObjectStorage } from "@corekg/integrations";
import { createPassageEvidenceWriter } from "@corekg/evidence";
import type { ModelGatewayService } from "@corekg/model-gateway";
import { DocumentService } from "@corekg/document";
import { PostgresDocumentRepository } from "@corekg/document";
import { PassageService } from "../src/application/passage-service.js";
import { PassageIndexEvolutionService } from "../src/application/index-evolution-service.js";
import { PostgresPassageRepository } from "../src/infrastructure/postgres-passage.repository.js";
import { createPassageList } from "../src/infrastructure/postgres-passage-list.js";
import { PostgresPassageSearch } from "../src/infrastructure/postgres-passage-search.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `passage_service_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");
const embedding = (): number[] => Array.from({ length: 1024 }, (_, index) => index / 1024);

describe.skipIf(!url)("passage service", () => {
  let db: Db;
  let orgId: number;
  let namespaceId: number;
  let providerId: number;
  let profileId: number;
  let storage: LocalObjectStorage;
  let storageDir: string;
  let profileState: { id: number; dimensions: number; scene: "embedding" } | undefined;

  const gateway = {
    primaryProfile: async () => profileState,
    profile: async (_orgId: number, id: number) =>
      profileState === undefined || profileState.id !== id ? undefined : profileState,
    embed: async ({ texts }: { texts: string[] }) => ({
      vectors: texts.map(() => embedding()),
      failedIndices: [],
    }),
  } as unknown as ModelGatewayService;

  const documents = (): DocumentService =>
    new DocumentService({
      db,
      repository: new PostgresDocumentRepository(db),
      storage,
      outbox: new PostgresOutboxWriter(),
      pipelineStarter: { start: async () => ({ runPublicId: "run-test", runId: 1 }) },
    });

  const passages = (): PassageService =>
    new PassageService({
      db,
      storage,
      repository: new PostgresPassageRepository(db),
      outbox: new PostgresOutboxWriter(),
      documents: documents(),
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
    storageDir = await mkdtemp(join(tmpdir(), "passage-service-"));
    storage = new LocalObjectStorage(storageDir);

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const namespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Team') returning id
    `.execute(db);
    namespaceId = Number(namespace.rows[0]!.id);
    const provider = await sql<{ id: string }>`
      insert into model_providers (public_id, org_id, name, base_url)
      values (${pid()}, ${orgId}, 'Local', 'http://127.0.0.1:8000') returning id
    `.execute(db);
    providerId = Number(provider.rows[0]!.id);
    const profile = await sql<{ id: string }>`
      insert into model_profiles (public_id, org_id, provider_id, scene, model, dimensions)
      values (${pid()}, ${orgId}, ${providerId}, 'embedding', 'bge-m3', 1024) returning id
    `.execute(db);
    profileId = Number(profile.rows[0]!.id);
  });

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

  async function createDocument(title: string): Promise<number> {
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, namespace_id, title, mime_type)
      values (${pid()}, ${orgId}, ${namespaceId}, ${title}, 'text/plain') returning id
    `.execute(db);
    return Number(document.rows[0]!.id);
  }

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
        {
          id: "b3",
          order: 3,
          type: "table",
          text: "",
          location: { page: 1, bbox: [0, 20, 10, 30] },
          table: { header_rows: 1, cells: [["item", "amount"], ["train", "100"]] },
        },
      ],
    });
  }

  async function createVersion(documentId: number, versionNo: number, kind: "text" | "excel") {
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no, content_hash,
        storage_uri, mime_type, content_kind
      ) values (
        ${pid()}, ${orgId}, ${namespaceId}, ${documentId}, ${versionNo}, ${pid()},
        'file:///tmp/source.txt', 'text/plain', ${kind}
      ) returning id
    `.execute(db);
    const versionId = Number(version.rows[0]!.id);
    if (kind === "text") {
      const ir = irOf(versionId, `v${versionNo}`);
      const stored = await storage.put({
        key: `${schema}/v${versionNo}.json`,
        body: Buffer.from(JSON.stringify(ir)),
        contentType: "application/json",
      });
      await sql`
        update document_versions
        set ir_uri = ${stored.uri}, parse_status = 'parsed', status = 'active'
        where id = ${versionId}
      `.execute(db);
    }
    return versionId;
  }

  async function counts(versionId: number) {
    const row = await sql<{ passages: string; chunks: string; evidences: string }>`
      select
        (select count(*) from passages where document_version_id = ${versionId}) as passages,
        (select count(*) from chunks where document_version_id = ${versionId}) as chunks,
        (select count(*) from evidences
          where document_version_id = ${versionId} and evidence_type = 'document_passage') as evidences
    `.execute(db);
    return row.rows[0]!;
  }

  async function createRunProfile(): Promise<number> {
    const row = await sql<{ id: string }>`
      insert into processing_profiles (
        public_id, org_id, namespace_id, name, version, content_kind, stages
      ) values (
        ${pid()}, ${orgId}, ${namespaceId}, ${pid()}, 1, 'text', '[]'::jsonb
      ) returning id
    `.execute(db);
    return Number(row.rows[0]!.id);
  }

  /** Mirrors pipeline start: bump generation, cancel running runs, insert the new run. */
  async function startRun(
    documentId: number,
    versionId: number,
    profileId: number,
    idempotencyKey: string,
  ): Promise<number> {
    return withTransaction(db, async (trx) => {
      const bumped = await sql<{ pipeline_generation: string }>`
        update document_versions set pipeline_generation = pipeline_generation + 1
        where id = ${versionId}
        returning pipeline_generation
      `.execute(trx);
      const fenceToken = Number(bumped.rows[0]!.pipeline_generation);
      await sql`
        update pipeline_runs set status = 'canceled', error = 'superseded_by:new', finished_at = now()
        where document_version_id = ${versionId} and status = 'running'
      `.execute(trx);
      const inserted = await sql<{ id: string }>`
        insert into pipeline_runs (
          public_id, org_id, namespace_id, document_id, document_version_id,
          profile_id, profile_version, origin, idempotency_key, fence_token
        ) values (
          ${pid()}, ${orgId}, ${namespaceId}, ${documentId}, ${versionId},
          ${profileId}, 1, 'reparse', ${idempotencyKey}, ${fenceToken}
        ) returning id
      `.execute(trx);
      return Number(inserted.rows[0]!.id);
    });
  }

  async function versionState(versionId: number, documentId: number) {
    const row = await sql<{
      index_status: string;
      published_run_id: string | null;
      current_version_id: string | null;
      pipeline_generation: string;
    }>`
      select v.index_status, v.published_run_id, v.pipeline_generation, d.current_version_id
      from document_versions v join documents d on d.id = ${documentId}
      where v.id = ${versionId}
    `.execute(db);
    return row.rows[0]!;
  }

  async function publishedEvents(documentId: number) {
    const rows = await sql<{
      event_id: string;
      event_type: string;
      event_version: number;
      aggregate_type: string;
      aggregate_id: string;
      aggregate_version: string;
      org_id: string;
      namespace_id: string;
      occurred_at: Date;
      trace_id: string;
      payload: Record<string, unknown>;
    }>`
      select event_id, event_type, event_version, aggregate_type, aggregate_id,
             aggregate_version, org_id, namespace_id, occurred_at, trace_id, payload
      from outbox_events
      where aggregate_id = ${String(documentId)}
        and event_type in ('document.published', 'passage.created', 'passage.invalidated')
      order by id
    `.execute(db);
    return rows.rows.map((row) =>
      parseEvent({
        event_id: row.event_id,
        event_type: row.event_type,
        event_version: row.event_version,
        aggregate_type: row.aggregate_type,
        aggregate_id: row.aggregate_id,
        aggregate_version: Number(row.aggregate_version),
        org_id: row.org_id,
        namespace_id: row.namespace_id,
        occurred_at: row.occurred_at.toISOString(),
        trace_id: row.trace_id,
        payload: row.payload,
      }),
    );
  }

  it("indexes lexically without a profile, then reembeds idempotently", async () => {
    profileState = undefined;
    const documentId = await createDocument("Policy");
    const versionId = await createVersion(documentId, 1, "text");

    const first = await passages().buildVersion({ versionId });
    expect(first.profileId).toBeNull();
    // v3 keeps the paragraph passage and isolates the table into its own passage.
    expect(first.passageCount).toBe(2);
    expect(first.chunkCount).toBe(2);

    const lexical = await sql<{ status: string; profile_id: string | null }>`
      select status, profile_id from chunks where document_version_id = ${versionId} order by id
    `.execute(db);
    expect(new Set(lexical.rows.map((row) => row.status))).toEqual(new Set(["lexical"]));

    const current = await sql<{ current_version_id: string; index_status: string }>`
      select d.current_version_id, v.index_status
      from documents d join document_versions v on v.id = ${versionId}
      where d.id = ${documentId}
    `.execute(db);
    expect(Number(current.rows[0]!.current_version_id)).toBe(versionId);
    expect(current.rows[0]!.index_status).toBe("indexed");

    const before = await counts(versionId);
    expect(Number(before.evidences)).toBe(first.passageCount);

    const written = await sql<{ namespace_id: string | null }>`
      select distinct namespace_id from passages where document_version_id = ${versionId}
    `.execute(db);
    expect(written.rows).toEqual([{ namespace_id: String(namespaceId) }]);
    const event = await sql<{ namespace_id: string | null }>`
      select namespace_id from outbox_events
      where aggregate_id = ${String(documentId)} and event_type = 'passage.created'
      order by id desc limit 1
    `.execute(db);
    expect(event.rows[0]).toEqual({ namespace_id: String(namespaceId) });

    profileState = { id: profileId, dimensions: 1024, scene: "embedding" };
    const reembed = await passages().reembed({ orgId, profileId });
    expect(reembed).toEqual({ embedded: first.chunkCount, failed: 0 });
    expect(await passages().reembed({ orgId, profileId })).toEqual({ embedded: 0, failed: 0 });

    const vectors = await sql<{ count: string }>`
      select count(*) from chunk_vectors where profile_id = ${profileId}
    `.execute(db);
    expect(vectors.rows[0]!.count).toBe(String(first.chunkCount));

    const passageIds = await sql<{ id: string }>`
      select id from passages where document_version_id = ${versionId} order by section_no
    `.execute(db);
    const rebuilt = await passages().buildVersion({ versionId });
    expect(rebuilt.embeddedCount).toBe(first.chunkCount);
    const passageIdsAfter = await sql<{ id: string }>`
      select id from passages where document_version_id = ${versionId} order by section_no
    `.execute(db);
    expect(passageIdsAfter.rows.map((row) => row.id)).toEqual(
      passageIds.rows.map((row) => row.id),
    );
    const after = await counts(versionId);
    expect(after.passages).toBe(before.passages);
    expect(after.chunks).toBe(before.chunks);
    expect(after.evidences).toBe(before.evidences);
  });

  it("replays embedding calls through external operations and leaves unknown results unresolved", async () => {
    profileState = { id: profileId, dimensions: 1024, scene: "embedding" };
    const documentId = await createDocument("Embed identity");
    const versionId = await createVersion(documentId, 1, "text");
    let calls = 0;
    let failNext = false;
    const flakyGateway = {
      primaryProfile: async () => profileState,
      profile: async (_orgId: number, id: number) =>
        profileState === undefined || profileState.id !== id ? undefined : profileState,
      embed: async ({ texts }: { texts: string[] }) => {
        calls += 1;
        if (failNext) {
          failNext = false;
          throw new Error("provider response lost");
        }
        return { vectors: texts.map(() => embedding()), failedIndices: [] };
      },
    } as unknown as ModelGatewayService;
    const operations = new ExternalOperationService({ db });
    const service = new PassageService({
      db,
      storage,
      repository: new PostgresPassageRepository(db),
      outbox: new PostgresOutboxWriter(),
      documents: documents(),
      gateway: flakyGateway,
      evidence: createPassageEvidenceWriter(db),
      externalOperations: operations,
    });

    await service.buildVersion({ versionId });
    const firstCalls = calls;
    expect(firstCalls).toBeGreaterThan(0);
    await service.buildVersion({ versionId });
    expect(calls).toBe(firstCalls);

    const nextVersion = await createVersion(documentId, 2, "text");
    failNext = true;
    const beforeUnknown = calls;
    await expect(service.buildVersion({ versionId: nextVersion })).rejects.toBeInstanceOf(
      ExternalOperationUnknownError,
    );
    expect(calls).toBe(beforeUnknown + 1);
    const pending = await sql<{ index_status: string }>`
      select index_status from document_versions where id = ${nextVersion}
    `.execute(db);
    expect(pending.rows[0]!.index_status).not.toBe("failed");

    await expect(service.buildVersion({ versionId: nextVersion })).rejects.toBeInstanceOf(
      ExternalOperationUnknownError,
    );
    expect(calls).toBe(beforeUnknown + 1);

    const unknowns = (await operations.listUnknown({ orgId, namespaceId })).filter((operation) =>
      operation.operationKey.includes(`:${nextVersion}:`),
    );
    expect(unknowns.length).toBeGreaterThan(0);
    for (const operation of unknowns) {
      await operations.reconcile({
        orgId,
        operationKey: operation.operationKey,
        status: "failed",
        error: "confirmed no provider side effect",
      });
    }
    await service.buildVersion({ versionId: nextVersion });
    expect(calls).toBe(beforeUnknown + 2);
    const indexed = await sql<{ index_status: string }>`
      select index_status from document_versions where id = ${nextVersion}
    `.execute(db);
    expect(indexed.rows[0]!.index_status).toBe("indexed");
  });

  it("switches to the new version and invalidates the previous one", async () => {
    profileState = { id: profileId, dimensions: 1024, scene: "embedding" };
    const documentId = await createDocument("Travel");
    const first = await createVersion(documentId, 1, "text");
    await passages().buildVersion({ versionId: first });

    const second = await createVersion(documentId, 2, "text");
    await passages().buildVersion({ versionId: second });

    const state = await sql<{ current_version_id: string }>`
      select current_version_id from documents where id = ${documentId}
    `.execute(db);
    expect(Number(state.rows[0]!.current_version_id)).toBe(second);

    const versions = await sql<{ id: string; status: string }>`
      select id, status from document_versions where document_id = ${documentId} order by version_no
    `.execute(db);
    expect(versions.rows.map((row) => row.status)).toEqual(["superseded", "active"]);

    const oldPassages = await sql<{ status: string }>`
      select distinct status from passages where document_version_id = ${first}
    `.execute(db);
    expect(oldPassages.rows.map((row) => row.status)).toEqual(["invalid"]);
    expect(await passages().invalidateVersion({ versionId: first })).toBe(0);

    expect(await passages().invalidateDocument({ documentId })).toBeGreaterThan(0);
    const all = await sql<{ status: string }>`
      select distinct status from passages where document_id = ${documentId}
    `.execute(db);
    expect(all.rows.map((row) => row.status)).toEqual(["invalid"]);
    expect(await passages().invalidateDocument({ documentId })).toBe(0);
  });

  it("detects stale chunker versions and swaps current passages atomically", async () => {
    profileState = { id: profileId, dimensions: 1024, scene: "embedding" };
    const documentId = await createDocument("Chunker evolution");
    const versionId = await createVersion(documentId, 1, "text");
    await passages().buildVersion({ versionId, chunkerVersion: "heading-v1" });

    const repository = new PostgresPassageRepository(db);
    const submitted: Array<{ versionId: number; chunkerVersion?: string }> = [];
    const evolution = new PassageIndexEvolutionService({
      repository,
      enqueuer: {
        submit: async (id, options) => {
          submitted.push({ versionId: id, ...(options?.chunkerVersion === undefined ? {} : { chunkerVersion: options.chunkerVersion }) });
          return { created: true };
        },
      },
    });
    const before = await evolution.status({ orgId, namespaceId });
    expect(before.staleVersions).toBe(1);
    expect(before.byChunkerVersion).toContainEqual({ chunkerVersion: "heading-v1", versions: 1 });

    await expect(evolution.rebuild({ orgId, namespaceId, limit: 10 })).resolves.toMatchObject({
      targetChunkerVersion: "v3",
      scanned: 1,
      enqueued: 1,
      alreadyQueued: 0,
    });
    expect(submitted).toEqual([{ versionId, chunkerVersion: "v3" }]);

    await passages().buildVersion({ versionId, chunkerVersion: "v3" });
    const statuses = await sql<{ chunker_version: string; status: string }>`
      select distinct chunker_version, status from passages
      where document_version_id = ${versionId}
      order by chunker_version
    `.execute(db);
    expect(statuses.rows).toEqual([
      { chunker_version: "heading-v1", status: "invalid" },
      { chunker_version: "v3", status: "active" },
    ]);
    const chunks = await sql<{ chunker_version: string }>`
      select distinct chunker_version from chunks where document_version_id = ${versionId}
    `.execute(db);
    expect(chunks.rows).toEqual([{ chunker_version: "v3" }]);
    const after = await evolution.status({ orgId, namespaceId });
    expect(after.staleVersions).toBe(0);
    expect(after.byChunkerVersion.map((entry) => entry.chunkerVersion)).toEqual(["v3"]);
  });

  it("fails the version when the embedding profile is not 1024 dimensions", async () => {
    profileState = { id: profileId, dimensions: 768, scene: "embedding" };
    const documentId = await createDocument("Wrong dims");
    const versionId = await createVersion(documentId, 1, "text");

    await expect(passages().buildVersion({ versionId })).rejects.toThrow(
      "embedding_dimension_unsupported",
    );
    const row = await sql<{ index_status: string; index_error: string }>`
      select index_status, index_error from document_versions where id = ${versionId}
    `.execute(db);
    expect(row.rows[0]!.index_status).toBe("failed");
    expect(row.rows[0]!.index_error).toBe("embedding_dimension_unsupported");
    const chunks = await sql<{ count: string }>`
      select count(*) from chunks where document_version_id = ${versionId}
    `.execute(db);
    expect(chunks.rows[0]!.count).toBe("0");
  });

  it("skips Excel versions", async () => {
    profileState = undefined;
    const documentId = await createDocument("Sheet");
    const versionId = await createVersion(documentId, 1, "excel");
    const result = await passages().buildVersion({ versionId });
    expect(result).toEqual({
      passageCount: 0,
      chunkCount: 0,
      embeddedCount: 0,
      failedCount: 0,
      profileId: null,
    });
    const row = await sql<{ index_status: string }>`
      select index_status from document_versions where id = ${versionId}
    `.execute(db);
    expect(row.rows[0]!.index_status).toBe("pending");
  });
  it("keeps staged run passages invisible until publish", async () => {
    profileState = undefined;
    const documentId = await createDocument("Staged");
    const versionId = await createVersion(documentId, 1, "text");
    const runProfileId = await createRunProfile();
    const runA = await startRun(documentId, versionId, runProfileId, "staged-a");

    const built = await passages().buildVersion({ versionId, publish: false, runId: runA });
    expect(built.passageCount).toBeGreaterThan(0);
    expect(built.chunkCount).toBeGreaterThan(0);

    const rows = await sql<{ status: string; run_id: string }>`
      select status, run_id from passages where document_version_id = ${versionId}
    `.execute(db);
    expect(rows.rows.length).toBe(built.passageCount);
    for (const row of rows.rows) {
      expect(row.status).toBe("staged");
      expect(Number(row.run_id)).toBe(runA);
    }
    const chunkRows = await sql<{ status: string; run_id: string }>`
      select status, run_id from chunks where document_version_id = ${versionId}
    `.execute(db);
    expect(chunkRows.rows.length).toBe(built.chunkCount);
    for (const row of chunkRows.rows) {
      expect(Number(row.run_id)).toBe(runA);
    }

    const repository = new PostgresPassageRepository(db);
    expect(await repository.countPassages(versionId)).toBe(0);
    expect(await repository.countRunPassages(versionId, runA)).toBe(built.passageCount);
    const list = createPassageList(db);
    const page = await list.listByVersion({ orgId, namespaceId, versionId, limit: 10 });
    expect(page.items).toEqual([]);
    const chunks = await list.listChunksByVersion({ orgId, namespaceId, versionId, limit: 10 });
    expect(chunks.items).toEqual([]);
    const search = new PostgresPassageSearch(db);
    const hits = await search.keyword({
      orgId,
      namespaceIds: [namespaceId],
      deniedDocumentIds: [],
      subjectIds: [],
      query: "reimbursement",
      limit: 10,
      profileId: null,
    });
    expect(hits.filter((hit) => hit.documentVersionId === versionId)).toEqual([]);

    const state = await versionState(versionId, documentId);
    expect(state.index_status).toBe("pending");
    expect(state.current_version_id).toBeNull();
    expect(state.published_run_id).toBeNull();
    const evidenceRows = await sql<{ count: string }>`
      select count(*) as count from evidences
      where document_version_id = ${versionId} and evidence_type = 'document_passage'
    `.execute(db);
    expect(evidenceRows.rows[0]!.count).toBe("0");
    expect(await publishedEvents(documentId)).toEqual([]);
  });

  it("rejects a superseded run publish without touching public state", async () => {
    profileState = undefined;
    const documentId = await createDocument("Superseded");
    const versionId = await createVersion(documentId, 1, "text");
    const runProfileId = await createRunProfile();
    const runA = await startRun(documentId, versionId, runProfileId, "fence-a");
    await passages().buildVersion({ versionId, publish: false, runId: runA });
    const runB = await startRun(documentId, versionId, runProfileId, "fence-b");

    const canceled = await sql<{ status: string }>`
      select status from pipeline_runs where id = ${runA}
    `.execute(db);
    expect(canceled.rows[0]!.status).toBe("canceled");

    await expect(
      passages().publishVersion({
        versionId,
        pipeline: { runId: runA, stepNo: 3, attemptNo: 1 },
      }),
    ).rejects.toMatchObject({ code: "run_superseded" });

    const state = await versionState(versionId, documentId);
    expect(state.index_status).toBe("pending");
    expect(state.current_version_id).toBeNull();
    expect(state.published_run_id).toBeNull();
    expect(Number(state.pipeline_generation)).toBe(2);
    const rows = await sql<{ status: string }>`
      select distinct status from passages where document_version_id = ${versionId}
    `.execute(db);
    expect(rows.rows.map((row) => row.status)).toEqual(["staged"]);
    const evidenceRows = await sql<{ count: string }>`
      select count(*) as count from evidences
      where document_version_id = ${versionId} and evidence_type = 'document_passage'
    `.execute(db);
    expect(evidenceRows.rows[0]!.count).toBe("0");
    expect(await publishedEvents(documentId)).toEqual([]);
    expect(runB).not.toBe(runA);
  });

  it("publishes the latest run atomically and invalidates older runs", async () => {
    profileState = { id: profileId, dimensions: 1024, scene: "embedding" };
    const documentId = await createDocument("Latest wins");
    const versionId = await createVersion(documentId, 1, "text");
    const runProfileId = await createRunProfile();
    const runA = await startRun(documentId, versionId, runProfileId, "atomic-a");
    const builtA = await passages().buildVersion({ versionId, publish: false, runId: runA });
    const runB = await startRun(documentId, versionId, runProfileId, "atomic-b");
    const builtB = await passages().buildVersion({ versionId, publish: false, runId: runB });
    expect(builtB.passageCount).toBeGreaterThan(0);

    await passages().publishVersion({
      versionId,
      actorId: 9,
      pipeline: { runId: runB, stepNo: 3, attemptNo: 1 },
    });

    const state = await versionState(versionId, documentId);
    expect(state.index_status).toBe("indexed");
    expect(Number(state.current_version_id)).toBe(versionId);
    expect(Number(state.published_run_id)).toBe(runB);

    const passageRows = await sql<{ id: string; status: string; run_id: string }>`
      select id, status, run_id from passages where document_version_id = ${versionId}
    `.execute(db);
    const activeB = passageRows.rows.filter((row) => Number(row.run_id) === runB);
    const oldA = passageRows.rows.filter((row) => Number(row.run_id) === runA);
    expect(activeB.length).toBe(builtB.passageCount);
    expect(oldA.length).toBe(builtA.passageCount);
    for (const row of activeB) {
      expect(row.status).toBe("active");
    }
    for (const row of oldA) {
      expect(row.status).toBe("invalid");
    }
    const chunkRows = await sql<{ status: string; run_id: string }>`
      select status, run_id from chunks where document_version_id = ${versionId}
    `.execute(db);
    for (const row of chunkRows.rows) {
      expect(row.status).toBe(Number(row.run_id) === runB ? "embedded" : "invalid");
    }
    const vectors = await sql<{ count: string }>`
      select count(*) as count from chunk_vectors cv
      join chunks c on c.id = cv.chunk_id
      where c.document_version_id = ${versionId}
    `.execute(db);
    expect(Number(vectors.rows[0]!.count)).toBe(builtB.chunkCount);

    const repository = new PostgresPassageRepository(db);
    expect(await repository.countPassages(versionId)).toBe(builtB.passageCount);
    const page = await createPassageList(db).listByVersion({
      orgId,
      namespaceId,
      versionId,
      limit: 50,
    });
    expect(page.items.length).toBe(builtB.passageCount);
    const hits = await new PostgresPassageSearch(db).keyword({
      orgId,
      namespaceIds: [namespaceId],
      deniedDocumentIds: [],
      subjectIds: [],
      query: "reimbursement",
      limit: 10,
      profileId: null,
    });
    const ownHits = hits.filter((hit) => hit.documentVersionId === versionId);
    expect(ownHits.length).toBeGreaterThan(0);

    const bIds = new Set(activeB.map((row) => Number(row.id)));
    const evidenceRows = await sql<{ passage_id: string; status: string }>`
      select passage_id, status from evidences
      where document_version_id = ${versionId} and evidence_type = 'document_passage'
    `.execute(db);
    expect(evidenceRows.rows.length).toBe(builtB.passageCount);
    for (const row of evidenceRows.rows) {
      expect(row.status).toBe("active");
      expect(bIds.has(Number(row.passage_id))).toBe(true);
    }

    const events = await publishedEvents(documentId);
    const published = events.filter((event) => event.event_type === "document.published");
    expect(published.length).toBe(1);
    expect(published[0]!.payload).toMatchObject({
      document_id: String(documentId),
      version_id: String(versionId),
      run_id: String(runB),
    });
    const created = events.filter((event) => event.event_type === "passage.created");
    expect(created.length).toBe(1);
    expect(created[0]!.payload).toMatchObject({
      document_version_id: String(versionId),
      passage_count: builtB.passageCount,
    });
  });

  it("allows only the latest of two concurrent staged runs to publish", async () => {
    profileState = undefined;
    const documentId = await createDocument("Concurrent reparse");
    const versionId = await createVersion(documentId, 1, "text");
    const runProfileId = await createRunProfile();
    const runA = await startRun(documentId, versionId, runProfileId, "concurrent-a");
    await passages().buildVersion({ versionId, publish: false, runId: runA });
    const runB = await startRun(documentId, versionId, runProfileId, "concurrent-b");
    await passages().buildVersion({ versionId, publish: false, runId: runB });
    // Simulate A's worker still in flight: running again, but with the stale fence.
    await sql`update pipeline_runs set status = 'running' where id = ${runA}`.execute(db);

    await expect(
      passages().publishVersion({
        versionId,
        pipeline: { runId: runA, stepNo: 3, attemptNo: 1 },
      }),
    ).rejects.toMatchObject({ code: "run_superseded" });
    const midState = await versionState(versionId, documentId);
    expect(midState.current_version_id).toBeNull();
    expect(midState.index_status).toBe("pending");

    await passages().publishVersion({
      versionId,
      pipeline: { runId: runB, stepNo: 3, attemptNo: 1 },
    });
    const state = await versionState(versionId, documentId);
    expect(Number(state.published_run_id)).toBe(runB);
    expect(state.index_status).toBe("indexed");
    const rows = await sql<{ run_id: string; status: string }>`
      select run_id, status from passages where document_version_id = ${versionId}
    `.execute(db);
    for (const row of rows.rows) {
      expect(row.status).toBe(Number(row.run_id) === runB ? "active" : "invalid");
    }
  });

  it("publishes excel through the fence and rejects stale runs", async () => {
    profileState = undefined;
    const documentId = await createDocument("Excel fence");
    const versionId = await createVersion(documentId, 1, "excel");
    await sql`
      update document_versions set parse_status = 'parsed', status = 'active'
      where id = ${versionId}
    `.execute(db);
    const runProfileId = await createRunProfile();
    const runA = await startRun(documentId, versionId, runProfileId, "excel-a");

    await passages().publishVersion({
      versionId,
      pipeline: { runId: runA, stepNo: 2, attemptNo: 1 },
    });
    const state = await versionState(versionId, documentId);
    expect(state.index_status).toBe("indexed");
    expect(Number(state.current_version_id)).toBe(versionId);
    expect(Number(state.published_run_id)).toBe(runA);
    const events = await publishedEvents(documentId);
    expect(events.map((event) => event.event_type)).toContain("document.published");
    expect(events[0]!.payload).toMatchObject({ run_id: String(runA) });
    const passageRows = await sql<{ count: string }>`
      select count(*) as count from passages where document_version_id = ${versionId}
    `.execute(db);
    expect(passageRows.rows[0]!.count).toBe("0");

    const staleDocumentId = await createDocument("Excel stale");
    const staleVersionId = await createVersion(staleDocumentId, 1, "excel");
    await sql`
      update document_versions set parse_status = 'parsed', status = 'active'
      where id = ${staleVersionId}
    `.execute(db);
    const staleRun = await startRun(staleDocumentId, staleVersionId, runProfileId, "excel-stale");
    await startRun(staleDocumentId, staleVersionId, runProfileId, "excel-newer");
    await expect(
      passages().publishVersion({
        versionId: staleVersionId,
        pipeline: { runId: staleRun, stepNo: 2, attemptNo: 1 },
      }),
    ).rejects.toMatchObject({ code: "run_superseded" });
    const staleState = await versionState(staleVersionId, staleDocumentId);
    expect(staleState.index_status).toBe("pending");
    expect(staleState.current_version_id).toBeNull();
    expect(staleState.published_run_id).toBeNull();
  });

  it("keeps legacy direct publish unchanged without pipeline meta", async () => {
    profileState = undefined;
    const documentId = await createDocument("Legacy publish");
    const versionId = await createVersion(documentId, 1, "text");
    const built = await passages().buildVersion({ versionId, publish: false });
    expect(built.passageCount).toBeGreaterThan(0);

    await passages().publishVersion({ versionId, actorId: 3 });
    const state = await versionState(versionId, documentId);
    expect(state.index_status).toBe("indexed");
    expect(Number(state.current_version_id)).toBe(versionId);
    expect(state.published_run_id).toBeNull();
    const rows = await sql<{ status: string; run_id: string | null }>`
      select status, run_id from passages where document_version_id = ${versionId}
    `.execute(db);
    for (const row of rows.rows) {
      expect(row.status).toBe("active");
      expect(row.run_id).toBeNull();
    }
    const events = await publishedEvents(documentId);
    expect(events.map((event) => event.event_type)).toEqual([
      "document.published",
      "passage.created",
    ]);
    expect(events[0]!.payload).not.toHaveProperty("run_id");
  });

  it("direct rebuild / rollback after a pipeline publish keeps a single active set", async () => {
    profileState = { id: profileId, dimensions: 1024, scene: "embedding" };
    const documentId = await createDocument("Direct after pipeline");
    const versionId = await createVersion(documentId, 1, "text");
    const runProfileId = await createRunProfile();
    const runB = await startRun(documentId, versionId, runProfileId, "direct-after-b");
    await passages().buildVersion({ versionId, publish: false, runId: runB });
    await passages().publishVersion({
      versionId,
      pipeline: { runId: runB, stepNo: 3, attemptNo: 1 },
    });
    expect(Number((await versionState(versionId, documentId)).published_run_id)).toBe(runB);

    const assertSingleActiveSet = async (expectedPassages: number, expectedChunks: number) => {
      const passageRows = await sql<{ status: string; run_id: string | null }>`
        select status, run_id from passages where document_version_id = ${versionId}
      `.execute(db);
      const active = passageRows.rows.filter((row) => row.status === "active");
      expect(active.length).toBe(expectedPassages);
      for (const row of active) {
        expect(row.run_id).toBeNull();
      }
      for (const row of passageRows.rows.filter((row) => Number(row.run_id) === runB)) {
        expect(row.status).toBe("invalid");
      }
      const chunkRows = await sql<{ status: string; run_id: string | null }>`
        select status, run_id from chunks where document_version_id = ${versionId}
      `.execute(db);
      for (const row of chunkRows.rows) {
        expect(row.status).toBe(row.run_id === null ? "embedded" : "invalid");
      }
      const vectors = await sql<{ run_id: string | null }>`
        select c.run_id from chunk_vectors cv join chunks c on c.id = cv.chunk_id
        where c.document_version_id = ${versionId}
      `.execute(db);
      expect(vectors.rows.length).toBe(expectedChunks);
      for (const row of vectors.rows) {
        expect(row.run_id).toBeNull();
      }
      expect(await new PostgresPassageRepository(db).countPassages(versionId)).toBe(
        expectedPassages,
      );
    };

    const rebuilt = await passages().buildVersion({ versionId, publish: false });
    expect(rebuilt.passageCount).toBeGreaterThan(0);
    await assertSingleActiveSet(rebuilt.passageCount, rebuilt.chunkCount);

    const rolledBack = await passages().rollbackVersion({ versionId });
    await assertSingleActiveSet(rolledBack.passageCount, rolledBack.chunkCount);
  });

});
