import { mkdtemp, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documentIrSchema, type DocumentIr } from "@corekg/contracts";
import { DocumentService, PostgresDocumentRepository } from "@corekg/document";
import { EvidenceService, PostgresEvidenceRepository, createPassageEvidenceLookup } from "@corekg/evidence";
import {
  PostgresOutboxWriter,
  createDb,
  destroyDb,
  runMigrations,
  type Db,
} from "@corekg/framework";
import { LocalObjectStorage } from "@corekg/integrations";
import type { ModelGatewayService } from "@corekg/model-gateway";
import {
  PassageService,
  PostgresPassageRepository,
  PostgresPassageSearch,
  type EvidenceWriter,
  type PassageEvidence,
} from "@corekg/passage";
import { RetrievalService } from "../src/application/retrieval-service.js";
import type { RetrievalServiceDeps } from "../src/application/ports.js";
import type { RetrievalItem } from "../src/domain/retrieval.js";

const passageItems = (items: RetrievalItem[]): Extract<RetrievalItem, { kind: "passage" }>[] =>
  items.filter((item): item is Extract<RetrievalItem, { kind: "passage" }> => item.kind === "passage");
import { PostgresQaSearch } from "../src/infrastructure/postgres-qa-search.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `retrieval_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");
const embedding = (): number[] => Array.from({ length: 1024 }, (_, index) => index / 1024);

describe.skipIf(!url)("retrieval integration", () => {
  let db: Db;
  let orgId: number;
  let namespaceId: number;
  let profileId: number;
  let storage: LocalObjectStorage;
  let storageDir: string;
  let evidence: EvidenceService;

  const gateway = {
    primaryProfile: async () => ({ id: profileId, dimensions: 1024, scene: "embedding" }),
    profile: async (_orgId: number, id: number) =>
      id === profileId ? { id: profileId, dimensions: 1024, scene: "embedding" } : undefined,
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
    storageDir = await mkdtemp(join(tmpdir(), "retrieval-"));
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
    const profile = await sql<{ id: string }>`
      insert into model_profiles (public_id, org_id, provider_id, scene, model, dimensions)
      values (${pid()}, ${orgId}, ${Number(provider.rows[0]!.id)}, 'embedding', 'bge-m3', 1024)
      returning id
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

  async function createVersion(label: string): Promise<{ documentId: number; versionId: number }> {
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, namespace_id, title, mime_type)
      values (${pid()}, ${orgId}, ${namespaceId}, ${label}, 'text/plain') returning id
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
    const ir: DocumentIr = documentIrSchema.parse({
      ir_version: "1.0",
      document_version_id: versionId,
      metadata: {
        title: label,
        language: "en",
        page_count: 1,
        parser: "test",
        parser_version: "1",
        partial: false,
      },
      blocks: [
        {
          id: "b1",
          order: 1,
          type: "paragraph",
          text: `${label} reimbursement policy text`,
          location: { page: 1, bbox: [0, 0, 10, 10] },
        },
      ],
    });
    const stored = await storage.put({
      key: `${schema}/${label}.json`,
      body: Buffer.from(JSON.stringify(ir)),
      contentType: "application/json",
    });
    await sql`
      update document_versions
      set ir_uri = ${stored.uri}, parse_status = 'parsed', status = 'active'
      where id = ${versionId}
    `.execute(db);
    return { documentId, versionId };
  }

  function service(
    overrides: Partial<RetrievalServiceDeps> = {},
    embed: "vector" | "none" = "vector",
  ): RetrievalService {
    return new RetrievalService({
      search: new PostgresPassageSearch(db),
      qa: new PostgresQaSearch(db),
      acl: {
        filterNamespaces: async ({ namespaceIds }) => ({
          allowedNamespaceIds: namespaceIds.filter((id) => id === namespaceId),
          skippedNamespaceIds: namespaceIds.filter((id) => id !== namespaceId),
          deniedDocumentIds: [],
        }),
        canReadDocuments: async ({ documents: candidates }) =>
          new Set(candidates.map((document) => document.documentId)),
      },
      embedder: {
        embed: async () => (embed === "vector" ? { profileId, vector: embedding() } : null),
      },
      reranker: {
        rerank: async ({ documents: texts }) =>
          texts.map((_, index) => ({ index, score: 1 - index / 100 })),
      },
      evidence: createPassageEvidenceLookup(db),
      ...overrides,
    });
  }

  const input = () => ({
    orgId,
    namespaceIds: [namespaceId],
    query: "reimbursement",
    aclSubject: { type: "user" as const, id: 9 },
  });

  it("finds an indexed passage with hybrid recall and evidence", async () => {
    const created = await createVersion("hybrid");
    await passages().buildVersion({ versionId: created.versionId });

    const result = await service().query({ ...input() });
    expect(result.degraded).toEqual([]);
    expect(result.items).toHaveLength(1);
    const first = passageItems(result.items)[0]!;
    expect(first.documentId).toBe(created.documentId);
    expect(first.scores.recall).toBeGreaterThan(0);
    expect(first.scores.rerank).not.toBeNull();
    expect(first.evidence).toHaveLength(1);
    expect(first.evidence[0]!.type).toBe("document_passage");
  });

  it("honours denied documents and skipped spaces", async () => {
    const created = await createVersion("denied");
    await passages().buildVersion({ versionId: created.versionId });

    const denied = await service(
      {
        acl: {
          filterNamespaces: async ({ namespaceIds }) => ({
            allowedNamespaceIds: namespaceIds,
            skippedNamespaceIds: [],
            deniedDocumentIds: [created.documentId],
          }),
          canReadDocuments: async () => new Set(),
        },
      },
      "none",
    ).query({ ...input(), query: "denied" });
    expect(denied.items).toEqual([]);

    const skipped = await service({}, "none").query({ ...input(), namespaceIds: [namespaceId, 999999] });
    expect(skipped.degraded).toContain("skipped_spaces");
  });

  it("keeps lexical recall working when there is no query embedding", async () => {
    const created = await createVersion("lexical");
    await passages().buildVersion({ versionId: created.versionId });

    const result = await service({}, "none").query({ ...input() });
    expect(result.degraded).toContain("vector_unavailable");
    expect(passageItems(result.items).some((item) => item.documentId === created.documentId)).toBe(true);
  });

  it("does not return documents that are no longer active", async () => {
    const created = await createVersion("softdeleted");
    await passages().buildVersion({ versionId: created.versionId });
    await sql`update documents set status = 'deleted' where id = ${created.documentId}`.execute(db);

    const result = await service({}, "none").query({
      ...input(),
      query: "softdeleted",
    });
    expect(result.items).toEqual([]);
  });

  it("does not return invalidated previous versions", async () => {
    const created = await createVersion("versioned");
    await passages().buildVersion({ versionId: created.versionId });
    await passages().invalidateVersion({ versionId: created.versionId });

    const result = await service({}, "none").query({
      ...input(),
      query: "versioned",
    });
    expect(result.items).toEqual([]);
  });

  it("returns a stored QA answer matched on a sub question", async () => {
    const main = await sql<{ id: string; public_id: string }>`
      insert into qa_pairs (public_id, org_id, namespace_id, question, answer)
      values (${pid()}, ${orgId}, ${namespaceId}, 'How do I reimburse?', 'Use the portal.')
      returning id, public_id
    `.execute(db);
    await sql`
      insert into qa_pairs (public_id, org_id, namespace_id, parent_id, question, answer)
      values (${pid()}, ${orgId}, ${namespaceId}, ${Number(main.rows[0]!.id)}, 'reimbursement process', '')
    `.execute(db);

    const result = await service({}, "none").query({
      ...input(),
      query: "reimbursement process",
    });
    const qa = result.items.find((item) => item.kind === "qa");
    expect(qa).toBeDefined();
    if (qa?.kind !== "qa") throw new Error("expected qa item");
    expect(qa.content).toBe("Use the portal.");
    expect(qa.qaPublicId).toBe(main.rows[0]!.public_id);
    expect(qa).not.toHaveProperty("evidence");
  });
});
