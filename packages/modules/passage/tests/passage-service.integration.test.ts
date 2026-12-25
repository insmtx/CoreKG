import { mkdtemp, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documentIrSchema, type DocumentIr } from "@corekg/contracts";
import {
  PostgresOutboxWriter,
  createDb,
  destroyDb,
  runMigrations,
  type Db,
} from "@corekg/framework";
import { LocalObjectStorage } from "@corekg/integrations";
import { EvidenceService, PostgresEvidenceRepository } from "@corekg/evidence";
import type { ModelGatewayService } from "@corekg/model-gateway";
import { DocumentService } from "@corekg/document";
import { PostgresDocumentRepository } from "@corekg/document";
import { PassageService } from "../src/application/passage-service.js";
import { PassageIndexEvolutionService } from "../src/application/index-evolution-service.js";
import type { EvidenceWriter, PassageEvidence } from "../src/application/ports.js";
import { PostgresPassageRepository } from "../src/infrastructure/postgres-passage.repository.js";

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
  let evidence: EvidenceService;

  const gateway = {
    primaryProfile: async () => profileState,
    profile: async (_orgId: number, id: number) =>
      profileState === undefined || profileState.id !== id ? undefined : profileState,
    embed: async ({ texts }: { texts: string[] }) => ({
      vectors: texts.map(() => embedding()),
      failedIndices: [],
    }),
  } as unknown as ModelGatewayService;

  const evidenceWriter: EvidenceWriter = {
    writePassages: (items: PassageEvidence[]) =>
      evidence
        .createBatch(
          items.map((item) => ({
            orgId: item.orgId,
            namespaceId: item.namespaceId,
            documentId: item.documentId,
            documentVersionId: item.documentVersionId,
            passageId: item.passageId,
            blockId: item.blockId,
            page: item.page,
            bbox: item.bbox,
            evidenceType: "document_passage" as const,
            content: item.content,
          })),
        )
        .then(() => undefined),
  };

  const documents = (): DocumentService =>
    new DocumentService({
      db,
      repository: new PostgresDocumentRepository(db),
      storage,
      outbox: new PostgresOutboxWriter(),
      parseQueue: { enqueue: async () => {} },
    });

  const passages = (): PassageService =>
    new PassageService({
      db,
      storage,
      repository: new PostgresPassageRepository(db),
      outbox: new PostgresOutboxWriter(),
      documents: documents(),
      gateway,
      evidence: evidenceWriter,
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
    evidence = new EvidenceService(new PostgresEvidenceRepository(db));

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

  it("indexes lexically without a profile, then reembeds idempotently", async () => {
    profileState = undefined;
    const documentId = await createDocument("Policy");
    const versionId = await createVersion(documentId, 1, "text");

    const first = await passages().buildVersion({ versionId });
    expect(first.profileId).toBeNull();
    expect(first.passageCount).toBe(2);
    expect(first.chunkCount).toBe(first.passageCount);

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
    await passages().buildVersion({ versionId, chunkerVersion: "v2" });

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
    expect(before.byChunkerVersion).toContainEqual({ chunkerVersion: "v2", versions: 1 });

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
      { chunker_version: "v2", status: "invalid" },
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
});
