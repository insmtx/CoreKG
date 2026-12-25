import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  createId,
  destroyDb,
  PostgresOutboxWriter,
  runMigrations,
  type Db,
} from "@corekg/framework";
import { createDocumentIngest } from "@corekg/document";
import { LocalObjectStorage } from "@corekg/integrations";
import { PostgresSourceRepository } from "../src/infrastructure/postgres-source.repository.js";
import { SyncService } from "../src/application/sync-service.js";
import type {
  ExternalItem,
  SourceConnector,
  SourceVersion,
} from "../src/application/ports.js";
import type { Source, SyncRecord } from "../src/domain/source.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `sync_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const pid = (): string => randomBytes(6).toString("hex");

interface FakeConnector extends SourceConnector {
  items: ExternalItem[];
  pages?: Array<{ items: ExternalItem[]; nextCursor: unknown; exhausted: boolean }>;
}

describe.skipIf(!url)("sync service", () => {
  let db: Db;
  let repository: PostgresSourceRepository;
  let sync: SyncService;
  let orgId: number;
  let namespaceId: number;
  let storageDir: string;
  let connector: FakeConnector;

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
    const namespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Team') returning id
    `.execute(db);
    namespaceId = Number(namespace.rows[0]!.id);

    storageDir = await mkdtemp(join(tmpdir(), "corekg-sync-"));
    repository = new PostgresSourceRepository(db);
    connector = {
      type: "manual",
      items: [],
      validateConfig() {},
      async list(input) {
        if (this.pages !== undefined) {
          const page = Number((input.cursor as { page?: number } | null)?.page ?? 1);
          return this.pages[page - 1]!;
        }
        return { items: this.items, nextCursor: null, exhausted: true };
      },
      async fetch(item) {
        return { bytes: Buffer.from(item.content ?? "", "utf8"), mime: "text/plain" };
      },
    };
    sync = new SyncService({
      db,
      repository,
      connectors: new Map([["manual", connector]]),
      documents: createDocumentIngest({
        db,
        storage: new LocalObjectStorage(storageDir),
        pipelineStarter: { start: async () => ({ runPublicId: "run-test", runId: 1 }) },
      }),
      outbox: new PostgresOutboxWriter(),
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

  async function newSource(name = `src-${pid()}`): Promise<Source> {
    return repository.create({
      publicId: createId(),
      orgId,
      namespaceId: namespaceId,
      sourceType: "manual",
      name,
      config: {},
      syncMode: "manual",
      scheduleCron: "",
      createdBy: 1,
    });
  }

  async function runSync(source: Source): Promise<SyncRecord> {
    const record = await repository.createSyncRecord({
      publicId: createId(),
      orgId,
      namespaceId: namespaceId,
      sourceId: source.id,
      mode: "manual",
      cursorBefore: await repository.getCursor(source.id),
    });
    await sync.run(record.id);
    const finished = await repository.findSyncRecord(record.id);
    return finished!;
  }

  async function versionCount(documentId: number): Promise<number> {
    const result = await sql<{ count: string }>`
      select count(*) from document_versions where document_id = ${documentId}
    `.execute(db);
    return Number(result.rows[0]!.count);
  }

  it("creates a document on first sync and reuses it on the same hash", async () => {
    connector.items = [
      { externalId: "a", title: "Doc A", content: "hello", mimeType: "text/plain" },
    ];
    const source = await newSource();
    const first = await runSync(source);
    expect(first.createdCount).toBe(1);
    expect(first.result).toBe("succeeded");

    const docs = await sql<{ id: string; source_id: string; title: string }>`
      select id, source_id, title from documents where namespace_id = ${namespaceId}
    `.execute(db);
    expect(docs.rows).toHaveLength(1);
    expect(docs.rows[0]!.source_id).toBe(String(source.id));
    expect(docs.rows[0]!.title).toBe("Doc A");
    const documentId = Number(docs.rows[0]!.id);

    const versions = await sql<SourceVersion>`select * from source_versions`.execute(db);
    expect(versions.rows).toHaveLength(1);

    const second = await runSync(source);
    expect(second.createdCount).toBe(0);
    expect(second.updatedCount).toBe(0);
    expect(await versionCount(documentId)).toBe(1);
    expect((await sql`select * from source_versions`.execute(db)).rows).toHaveLength(1);

    const event = await sql<{ payload: { document_count: number; failed_count: number } }>`
      select payload from outbox_events where event_type = 'source.synced' order by id
    `.execute(db);
    expect(event.rows).toHaveLength(2);
    expect(event.rows[0]!.payload).toMatchObject({ document_count: 1, failed_count: 0 });
  });

  it("creates a new version when the remote content changes", async () => {
    const source = await newSource();
    connector.items = [{ externalId: "b", title: "Doc B", content: "v1" }];
    await runSync(source);
    const document = await sql<{ id: string; public_id: string }>`
      select id, public_id from documents where title = 'Doc B'
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);

    connector.items = [{ externalId: "b", title: "Doc B", content: "v2" }];
    const changed = await runSync(source);
    expect(changed.createdCount).toBe(0);
    expect(changed.updatedCount).toBe(1);
    expect(await versionCount(documentId)).toBe(2);
    expect((await sql`select * from source_versions`.execute(db)).rows.length).toBeGreaterThan(0);
  });

  it("advances a paged cursor and ingests every page", async () => {
    const source = await newSource();
    connector.pages = [
      {
        items: [
          { externalId: "p1", title: "P1", content: "one" },
          { externalId: "p2", title: "P2", content: "two" },
        ],
        nextCursor: { page: 2 },
        exhausted: false,
      },
      {
        items: [{ externalId: "p3", title: "P3", content: "three" }],
        nextCursor: { page: 3 },
        exhausted: true,
      },
    ];
    const result = await runSync(source);
    expect(result.createdCount).toBe(3);
    expect(await repository.getCursor(source.id)).toEqual({ page: 3 });
    delete connector.pages;
  });

  it("soft-deletes documents missing from a full sync", async () => {
    const source = await newSource();
    connector.items = [{ externalId: "gone", title: "Gone", content: "bye" }];
    await runSync(source);
    const document = await sql<{ id: string }>`
      select id from documents where title = 'Gone'
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);

    connector.items = [];
    const removed = await runSync(source);
    expect(removed.deletedCount).toBe(1);
    const status = await sql<{ status: string }>`
      select status from documents where id = ${documentId}
    `.execute(db);
    expect(status.rows[0]!.status).toBe("deleted");

    connector.items = [{ externalId: "gone", title: "Gone", content: "bye" }];
    const restored = await runSync(source);
    expect(restored.createdCount).toBe(1);
    const active = await sql<{ count: string }>`
      select count(*) from documents where title = 'Gone' and status = 'active'
    `.execute(db);
    expect(Number(active.rows[0]!.count)).toBe(1);
  });

  it("marks the record failed when the connector throws", async () => {
    const source = await newSource();
    connector.items = [{ externalId: "boom", title: "Boom", content: "x" }];
    const record = await repository.createSyncRecord({
      publicId: createId(),
      orgId,
      namespaceId: namespaceId,
      sourceId: source.id,
      mode: "manual",
      cursorBefore: {},
    });
    const broken: SourceConnector = {
      type: "manual",
      validateConfig() {},
      async list() {
        throw new Error("upstream down");
      },
      async fetch() {
        throw new Error("unreachable");
      },
    };
    const failing = new SyncService({
      db,
      repository,
      connectors: new Map([["manual", broken]]),
      documents: createDocumentIngest({
        db,
        storage: new LocalObjectStorage(storageDir),
        pipelineStarter: { start: async () => ({ runPublicId: "run-test", runId: 1 }) },
      }),
      outbox: new PostgresOutboxWriter(),
    });
    await failing.run(record.id);
    const finished = await repository.findSyncRecord(record.id);
    expect(finished!.result).toBe("failed");
    expect(finished!.error).toContain("upstream down");
    const sourceRow = await repository.findById(source.id);
    expect(sourceRow!.syncStatus).toBe("failed");
  });
});
