import { afterEach, describe, expect, it } from "vitest";
import type { Db, OutboxWriter } from "@corekg/framework";
import { createGmailSourceConnector, createSourceConnectors } from "@corekg/integrations";
import { SyncService } from "../src/application/sync-service.js";
import type {
  DocumentIngestPort,
  SourceRepository,
  SourceVersion,
} from "../src/application/ports.js";
import type { Source, SyncRecord } from "../src/domain/source.js";

const fakeDb = {
  transaction: () => ({
    execute: async (fn: (trx: unknown) => Promise<unknown>) => fn({}),
  }),
} as unknown as Db;

afterEach(() => {
  delete process.env.SOURCE_GMAIL_SYNC_TOKEN;
});

describe("external connector sync accounting", () => {
  it("tracks created, updated, deleted and failed items through the sync record", async () => {
    process.env.SOURCE_GMAIL_SYNC_TOKEN = "gmail-token";
    const source: Source = {
      id: 1,
      publicId: "src_gmail",
      orgId: 10,
      namespaceId: 100,
      sourceType: "gmail",
      name: "Gmail",
      config: { token_ref: "SOURCE_GMAIL_SYNC_TOKEN" },
      syncMode: "manual",
      scheduleCron: "",
      syncStatus: "idle",
      lastSyncAt: null,
      status: "active",
      createdAt: new Date(),
    };
    const record: SyncRecord = {
      id: 500,
      publicId: "sync_1",
      orgId: 10,
      namespaceId: 100,
      sourceId: 1,
      jobId: 1,
      mode: "manual",
      startedAt: new Date(),
      finishedAt: null,
      result: "running",
      createdCount: 0,
      updatedCount: 0,
      deletedCount: 0,
      failedCount: 0,
      error: "",
      cursorBefore: null,
      cursorAfter: null,
    };
    let finished: Parameters<SourceRepository["finishSyncRecord"]>[2] | undefined;
    const deleted: string[] = [];
    const created: string[] = [];
    const added: string[] = [];
    const inserted: string[] = [];
    let savedCursor: unknown = "not-set";
    let syncEvent: { payload?: Record<string, unknown>; event_type?: string } | undefined;

    const repository = {
      async findSyncRecord(id: number) {
        return id === record.id ? record : undefined;
      },
      async findById(id: number) {
        return id === source.id ? source : undefined;
      },
      async finishSyncRecord(_trx: unknown, _id: number, input: never) {
        finished = input as Parameters<SourceRepository["finishSyncRecord"]>[2];
      },
      async setCursor(_sourceId: number, cursor: unknown) {
        savedCursor = cursor;
      },
      async setSyncState() {},
      async findVersionByHash() {
        return undefined;
      },
      async latestVersion(_sourceId: number, externalId: string) {
        if (externalId !== "m1") {
          return undefined;
        }
        return {
          id: 1,
          sourceId: 1,
          externalId: "m1",
          externalRevision: "old",
          contentHash: "old",
          mimeType: "text/plain",
          storageUri: "s3://old",
          documentId: 5,
          documentVersionId: 6,
          documentPublicId: "doc_existing",
        } satisfies SourceVersion;
      },
      async insertVersion(input: {
        externalId: string;
        externalRevision: string;
        contentHash: string;
        mimeType: string;
        storageUri: string;
        documentId: number;
        documentVersionId: number;
      }) {
        inserted.push(input.externalId);
        return { ...input, documentPublicId: null } as never;
      },
      async listTrackedDocuments() {
        return [{ externalId: "old", documentId: 99, documentPublicId: "doc_old" }];
      },
    } as unknown as SourceRepository;

    const documents: DocumentIngestPort = {
      async create(input) {
        created.push(input.title);
        return {
          documentId: 10,
          documentPublicId: "doc_new",
          versionId: 11,
          storageUri: "s3://new",
          contentHash: "hash",
          created: true,
        };
      },
      async addVersion(input) {
        added.push(input.documentPublicId);
        return {
          documentId: 5,
          documentPublicId: input.documentPublicId,
          versionId: 7,
          storageUri: "s3://updated",
          contentHash: "hash",
          created: false,
        };
      },
      async delete(input) {
        deleted.push(input.publicId);
      },
    };
    const outbox = {
      async append(_trx: unknown, event: { payload?: Record<string, unknown>; event_type?: string }) {
        syncEvent = event;
      },
    } as unknown as OutboxWriter;

    const transport = async (url: string): Promise<Response> => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/profile")) {
        return new Response(JSON.stringify({ historyId: "777" }), {
          headers: { "content-type": "application/json" },
        });
      }
      if (parsed.pathname.endsWith("/messages")) {
        return new Response(
          JSON.stringify({
            messages: [
              { id: "m1", threadId: "t1" },
              { id: "m2", threadId: "t2" },
              { id: "m3", threadId: "t3" },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      if (parsed.pathname.endsWith("/messages/m2")) {
        return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
      }
      const id = parsed.pathname.split("/").at(-1)!;
      return new Response(
        JSON.stringify({
          id,
          internalDate: id === "m1" ? "1760000000000" : "1760000001000",
          payload: {
            mimeType: "text/plain",
            headers: [{ name: "Subject", value: `Subject ${id}` }],
            body: { data: Buffer.from(`Body ${id}`).toString("base64url") },
          },
        }),
        { headers: { "content-type": "application/json" } },
      );
    };

    const sync = new SyncService({
      db: fakeDb,
      repository,
      connectors: createSourceConnectors([createGmailSourceConnector(transport)]),
      documents,
      outbox,
    });
    await sync.run(record.id);

    expect(finished).toBeDefined();
    expect(finished!.result).toBe("partial");
    expect(finished!.createdCount).toBe(1);
    expect(finished!.updatedCount).toBe(1);
    expect(finished!.deletedCount).toBe(1);
    expect(finished!.failedCount).toBe(1);
    expect(finished!.error).toBe("m2: upstream_status_500");
    expect(finished!.cursorAfter).toEqual({ historyId: "777" });
    expect(savedCursor).toEqual({ historyId: "777" });
    expect(created).toEqual(["Gmail message m3"]);
    expect(added).toEqual(["doc_existing"]);
    expect(deleted).toEqual(["doc_old"]);
    expect(inserted.sort()).toEqual(["m1", "m3"]);
    expect(syncEvent).toMatchObject({
      event_type: "source.synced",
      payload: { document_count: 2, failed_count: 1, result: "partial" },
    });
  });

  it("passes the stored historyId cursor to the connector and applies incremental deletions", async () => {
    process.env.SOURCE_GMAIL_SYNC_TOKEN = "gmail-token";
    const source: Source = {
      id: 2,
      publicId: "src_gmail_inc",
      orgId: 10,
      namespaceId: 100,
      sourceType: "gmail",
      name: "Gmail incremental",
      config: { token_ref: "SOURCE_GMAIL_SYNC_TOKEN" },
      syncMode: "manual",
      scheduleCron: "",
      syncStatus: "idle",
      lastSyncAt: null,
      status: "active",
      createdAt: new Date(),
    };
    const record: SyncRecord = {
      id: 501,
      publicId: "sync_2",
      orgId: 10,
      namespaceId: 100,
      sourceId: 2,
      jobId: 1,
      mode: "manual",
      startedAt: new Date(),
      finishedAt: null,
      result: "running",
      createdCount: 0,
      updatedCount: 0,
      deletedCount: 0,
      failedCount: 0,
      error: "",
      cursorBefore: { historyId: "100" },
      cursorAfter: null,
    };
    let finished: Parameters<SourceRepository["finishSyncRecord"]>[2] | undefined;
    let savedCursor: unknown;
    const created: string[] = [];
    const deleted: string[] = [];
    const transport = async (url: string): Promise<Response> => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/history")) {
        if (parsed.searchParams.get("startHistoryId") !== "100") {
          return new Response(JSON.stringify({ error: "bad start" }), { status: 400 });
        }
        return new Response(
          JSON.stringify({
            history: [
              {
                id: "101",
                messagesAdded: [{ message: { id: "m1", threadId: "t1" } }],
                messagesDeleted: [{ message: { id: "gone", threadId: "tg" } }],
              },
            ],
            historyId: "200",
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      if (parsed.pathname.endsWith("/messages/m1")) {
        return new Response(
          JSON.stringify({
            id: "m1",
            payload: {
              mimeType: "text/plain",
              headers: [{ name: "Subject", value: "New mail" }],
              body: { data: Buffer.from("New body").toString("base64url") },
            },
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    };
    const repository = {
      async findSyncRecord(id: number) {
        return id === record.id ? record : undefined;
      },
      async findById(id: number) {
        return id === source.id ? source : undefined;
      },
      async finishSyncRecord(_trx: unknown, _id: number, input: never) {
        finished = input as Parameters<SourceRepository["finishSyncRecord"]>[2];
      },
      async setCursor(_sourceId: number, cursor: unknown) {
        savedCursor = cursor;
      },
      async setSyncState() {},
      async findVersionByHash() {
        return undefined;
      },
      async latestVersion() {
        return undefined;
      },
      async insertVersion(input: Record<string, unknown>) {
        return input as never;
      },
      async listTrackedDocuments() {
        return [{ externalId: "gone", documentId: 99, documentPublicId: "doc_gone" }];
      },
    } as unknown as SourceRepository;
    const documents: DocumentIngestPort = {
      async create(input) {
        created.push(input.title);
        return {
          documentId: 10,
          documentPublicId: "doc_new",
          versionId: 11,
          storageUri: "s3://new",
          contentHash: "hash",
          created: true,
        };
      },
      async addVersion() {
        throw new Error("should not update");
      },
      async delete(input) {
        deleted.push(input.publicId);
      },
    };
    const outbox = {
      async append() {},
    } as unknown as OutboxWriter;

    const sync = new SyncService({
      db: fakeDb,
      repository,
      connectors: createSourceConnectors([createGmailSourceConnector(transport)]),
      documents,
      outbox,
    });
    await sync.run(record.id);

    expect(finished).toBeDefined();
    expect(finished!.result).toBe("succeeded");
    expect(finished!.createdCount).toBe(1);
    expect(finished!.deletedCount).toBe(1);
    expect(finished!.cursorAfter).toEqual({ historyId: "200" });
    expect(savedCursor).toEqual({ historyId: "200" });
    expect(created).toEqual(["Gmail message m1"]);
    expect(deleted).toEqual(["doc_gone"]);
  });
});
