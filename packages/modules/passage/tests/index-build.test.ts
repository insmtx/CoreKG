import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import {
  AppError,
  type Db,
  type NamespacePluginGate,
  type OutboxWriter,
} from "@corekg/framework";
import type { DocumentIr } from "@corekg/contracts";
import type { ModelGatewayService } from "@corekg/model-gateway";
import { PassageService } from "../src/application/passage-service.js";
import type {
  DocumentIndexPort,
  EvidenceWriter,
  PassageRepository,
  PassageVersionContext,
  Trx,
} from "../src/application/ports.js";

const fakeDb = {
  transaction: () => ({
    execute: <T>(fn: (trx: Trx) => Promise<T>) => fn({} as Trx),
  }),
} as unknown as Db;

const irOf = (versionId: number): DocumentIr => ({
  ir_version: "1.0",
  document_version_id: versionId,
  metadata: {
    title: "Doc",
    language: "en",
    page_count: 1,
    parser: "plaintext",
    parser_version: "1",
    partial: false,
  },
  blocks: [
    {
      id: "b1",
      order: 1,
      type: "paragraph",
      text: "reimbursement policy text",
      location: { page: 1, bbox: [0, 0, 10, 10] },
    },
  ],
});

describe("PassageService index/publish split", () => {
  it("builds without publishing, then publish switches and emits passage.created", async () => {
    const statuses: string[] = [];
    const switches: Array<{
      versionId: number;
      embeddingProfileId: number | null;
      auditAction?: string | undefined;
      auditReason?: string | undefined;
    }> = [];
    const events: EventEnvelope[] = [];
    const version: PassageVersionContext = {
      versionId: 4,
      documentId: 3,
      orgId: 1,
      namespaceId: 2,
      versionNo: 1,
      documentPublicId: "doc",
      versionPublicId: "ver",
      irUri: "file:///ir.json",
      contentKind: "text",
      parseStatus: "parsed",
      versionStatus: "active",
      indexStatus: "pending",
    };
    const saved: Array<{
      chunkerVersion: string;
      passages: Array<{ chunkerVersion: string }>;
    }> = [];
    const repository = {
      findVersionContext: async (id: number) => (id === version.versionId ? version : undefined),
      saveVersion: async (
        _trx: Trx,
        input: { chunkerVersion: string; passages: Array<{ chunkerVersion: string }> },
      ) => {
        saved.push({ chunkerVersion: input.chunkerVersion, passages: input.passages });
        return {
          passageIds: [10],
          chunks: [{ chunkId: 20, passageId: 10, content: "reimbursement policy text" }],
        };
      },
      countPassages: async () => 1,
    } as unknown as PassageRepository;
    const storage = {
      get: async () => Buffer.from(JSON.stringify(irOf(version.versionId))),
      keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
    };
    const documents: DocumentIndexPort = {
      setIndexStatus: async ({ status }) => {
        statuses.push(status);
      },
      switchCurrentVersion: async (input) => {
        switches.push({
          versionId: input.versionId,
          embeddingProfileId: input.embeddingProfileId,
          auditAction: input.audit?.action,
          auditReason: input.audit?.reason,
        });
        return { previousVersionId: null };
      },
    };
    const outbox: OutboxWriter = {
      append: async (_trx, event) => {
        events.push(event);
      },
    };
    const service = new PassageService({
      db: fakeDb,
      storage: storage as never,
      repository,
      outbox,
      documents,
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: { writePassages: async () => {} } as EvidenceWriter,
    });

    const built = await service.buildVersion({ versionId: version.versionId, publish: false });
    expect(built.passageCount).toBe(1);
    expect(statuses).toEqual(["indexing", "indexed"]);
    expect(switches).toEqual([]);
    expect(events).toEqual([]);

    await service.publishVersion({ versionId: version.versionId, actorId: 9 });
    expect(switches).toEqual([
      {
        versionId: version.versionId,
        embeddingProfileId: null,
        auditAction: "passage.publish",
        auditReason: "passage.publish",
      },
    ]);
    expect(events.map((event) => event.event_type)).toEqual(["passage.created"]);
    expect(events[0]!.payload).toMatchObject({ document_version_id: "4", passage_count: 1 });
    expect(saved[0]?.chunkerVersion).toBe("v3");
    expect(saved[0]?.passages[0]?.chunkerVersion).toBe("v3");

    await service.buildVersion({
      versionId: version.versionId,
      publish: false,
      chunkerVersion: "heading-v1",
    });
    expect(saved[1]?.chunkerVersion).toBe("heading-v1");
    expect(saved[1]?.passages[0]?.chunkerVersion).toBe("heading-v1");
    await expect(
      service.buildVersion({ versionId: version.versionId, chunkerVersion: "nope" }),
    ).rejects.toMatchObject({ code: "invalid_argument", message: "chunker_version_invalid" });
  });

  it("resolves chunk ACL at index time and passes it to saveVersion", async () => {
    const version: PassageVersionContext = {
      versionId: 9,
      documentId: 7,
      orgId: 1,
      namespaceId: 2,
      versionNo: 1,
      documentPublicId: "doc",
      versionPublicId: "ver",
      irUri: "file:///ir.json",
      contentKind: "text",
      parseStatus: "parsed",
      versionStatus: "active",
      indexStatus: "pending",
    };
    const aclCalls: Array<Record<string, number>> = [];
    let savedAcl: unknown;
    const service = new PassageService({
      db: fakeDb,
      storage: {
        get: async () => Buffer.from(JSON.stringify(irOf(version.versionId))),
        keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
      } as never,
      repository: {
        findVersionContext: async () => version,
        saveVersion: async (
          _trx: Trx,
          input: { chunkAcl?: unknown },
        ) => {
          savedAcl = input.chunkAcl;
          return {
            passageIds: [10],
            chunks: [{ chunkId: 20, passageId: 10, content: "text" }],
          };
        },
      } as unknown as PassageRepository,
      outbox: { append: async () => {} },
      documents: {
        setIndexStatus: async () => {},
        switchCurrentVersion: async () => ({ previousVersionId: null }),
      },
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: { writePassages: async () => {} } as EvidenceWriter,
      chunkAcl: {
        resolve: async (input) => {
          aclCalls.push(input);
          return {
            visibility: "space",
            aclRead: [3],
            aclDeptRead: [4, 5],
            aclOrg: true,
            aclTruncated: false,
          };
        },
      },
    });

    await service.buildVersion({ versionId: version.versionId, publish: false });
    expect(aclCalls).toEqual([{ orgId: 1, namespaceId: 2, documentId: 7 }]);
    expect(savedAcl).toEqual({
      visibility: "space",
      aclRead: [3],
      aclDeptRead: [4, 5],
      aclOrg: true,
      aclTruncated: false,
    });
  });

  it("rebuilds a superseded version and switches back for rollback", async () => {
    const version: PassageVersionContext = {
      versionId: 7,
      documentId: 5,
      orgId: 1,
      namespaceId: 2,
      versionNo: 1,
      documentPublicId: "doc",
      versionPublicId: "ver",
      irUri: "file:///ir.json",
      contentKind: "text",
      parseStatus: "parsed",
      versionStatus: "superseded",
      indexStatus: "indexed",
    };
    let switchInput: { allowSuperseded?: boolean | undefined; versionId: number } | undefined;
    const service = new PassageService({
      db: fakeDb,
      storage: {
        get: async () => Buffer.from(JSON.stringify(irOf(version.versionId))),
        keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
      } as never,
      repository: {
        findVersionContext: async () => version,
        saveVersion: async () => ({
          passageIds: [10],
          chunks: [{ chunkId: 20, passageId: 10, content: "text" }],
        }),
      } as unknown as PassageRepository,
      outbox: { append: async () => {} },
      documents: {
        setIndexStatus: async () => {},
        switchCurrentVersion: async (input) => {
          switchInput = { versionId: input.versionId, allowSuperseded: input.allowSuperseded };
          return { previousVersionId: 8 };
        },
      },
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: { writePassages: async () => {} } as EvidenceWriter,
    });

    const result = await service.rollbackVersion({ versionId: version.versionId, actorId: 3 });
    expect(result.passageCount).toBe(1);
    expect(switchInput).toEqual({ versionId: 7, allowSuperseded: true });
  });

  it("does not invalidate a version when it is rebuilt while already current", async () => {
    const version: PassageVersionContext = {
      versionId: 8,
      documentId: 6,
      orgId: 1,
      namespaceId: 2,
      versionNo: 1,
      documentPublicId: "doc",
      versionPublicId: "ver",
      irUri: "file:///ir.json",
      contentKind: "text",
      parseStatus: "parsed",
      versionStatus: "active",
      indexStatus: "pending",
    };
    const invalidated: number[] = [];
    const events: EventEnvelope[] = [];
    const repository = {
      findVersionContext: async () => version,
      saveVersion: async () => ({
        passageIds: [10],
        chunks: [{ chunkId: 20, passageId: 10, content: "text" }],
      }),
      invalidateVersion: async (_trx: Trx, versionId: number) => {
        invalidated.push(versionId);
        return 1;
      },
      countPassages: async () => 1,
    } as unknown as PassageRepository;
    const service = new PassageService({
      db: fakeDb,
      storage: {
        get: async () => Buffer.from(JSON.stringify(irOf(version.versionId))),
        keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
      } as never,
      repository,
      outbox: {
        append: async (_trx, event) => {
          events.push(event);
        },
      },
      documents: {
        setIndexStatus: async () => {},
        switchCurrentVersion: async (input) => {
          await input.onSwitched?.({} as Trx, {
            previousVersionId: version.versionId,
          });
          return { previousVersionId: version.versionId };
        },
      },
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: { writePassages: async () => {} } as EvidenceWriter,
    });

    await service.buildVersion({ versionId: version.versionId });
    expect(invalidated).toEqual([]);
    expect(events.map((event) => event.event_type)).toEqual(["passage.created"]);
  });

  it("embeds chunks in configurable batches", async () => {
    const version: PassageVersionContext = {
      versionId: 6,
      documentId: 4,
      orgId: 1,
      namespaceId: 2,
      versionNo: 1,
      documentPublicId: "doc",
      versionPublicId: "ver",
      irUri: "file:///ir.json",
      contentKind: "text",
      parseStatus: "parsed",
      versionStatus: "active",
      indexStatus: "pending",
    };
    const batchSizes: number[] = [];
    const upserted: number[] = [];
    const statusCalls: Array<{ ids: number[]; status: string }> = [];
    const repository = {
      findVersionContext: async () => version,
      vectorsAvailable: async () => true,
      saveVersion: async () => ({
        passageIds: [10],
        chunks: [
          { chunkId: 1, passageId: 10, content: "one" },
          { chunkId: 2, passageId: 10, content: "two" },
          { chunkId: 3, passageId: 10, content: "three" },
        ],
      }),
      upsertVectors: async (items: Array<{ chunkId: number }>) => {
        upserted.push(...items.map((item) => item.chunkId));
      },
      setChunkStatuses: async (_trx: Trx, ids: number[], status: string) => {
        statusCalls.push({ ids, status });
      },
      finalizeChunkerVersion: async (_trx: Trx, _versionId: number, chunkerVersion: string) => {
        statusCalls.push({ ids: [], status: `finalize:${chunkerVersion}` });
      },
    } as unknown as PassageRepository;
    const service = new PassageService({
      db: fakeDb,
      storage: {
        get: async () => Buffer.from(JSON.stringify(irOf(version.versionId))),
        keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
      } as never,
      repository,
      outbox: { append: async () => {} },
      documents: {
        setIndexStatus: async () => {},
        switchCurrentVersion: async () => ({ previousVersionId: null }),
      },
      gateway: {
        primaryProfile: async () => ({ id: 7, dimensions: 1024 }),
        embed: async (input: { texts: string[] }) => {
          batchSizes.push(input.texts.length);
          return {
            vectors: input.texts.map(() => Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))),
          };
        },
      } as unknown as ModelGatewayService,
      evidence: { writePassages: async () => {} } as EvidenceWriter,
      embedBatchSize: 2,
    });

    const result = await service.buildVersion({
      versionId: version.versionId,
      publish: false,
    });
    expect(batchSizes).toEqual([2, 1]);
    expect(upserted).toEqual([1, 2, 3]);
    expect(statusCalls).toEqual([
      { ids: [1, 2, 3], status: "embedded" },
      { ids: [], status: "failed" },
      { ids: [], status: "finalize:v3" },
    ]);
    expect(result.embeddedCount).toBe(3);
  });

  it("gates the selected chunker plugin in the version namespace", async () => {
    const calls: Array<[number, string]> = [];
    const disabled = new Set(["chunker.heading-v1"]);
    const gate: NamespacePluginGate = {
      isEnabled: async (namespaceId, key) => {
        calls.push([namespaceId, key]);
        return !disabled.has(key);
      },
      isAnyEnabled: async (namespaceId, keys) => {
        for (const key of keys) {
          if (await gate.isEnabled(namespaceId, key)) {
            return true;
          }
        }
        return false;
      },
      requireEnabled: async (namespaceId, key) => {
        calls.push([namespaceId, key]);
        if (disabled.has(key)) {
          throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
        }
      },
    };
    const statuses: string[] = [];
    const saved: Array<{ chunkerVersion: string }> = [];
    const version: PassageVersionContext = {
      versionId: 4,
      documentId: 3,
      orgId: 1,
      namespaceId: 2,
      versionNo: 1,
      documentPublicId: "doc",
      versionPublicId: "ver",
      irUri: "file:///ir.json",
      contentKind: "text",
      parseStatus: "parsed",
      versionStatus: "active",
      indexStatus: "pending",
    };
    const service = new PassageService({
      db: fakeDb,
      storage: {
        get: async () => Buffer.from(JSON.stringify(irOf(version.versionId))),
        keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
      } as never,
      repository: {
        findVersionContext: async () => version,
        saveVersion: async (_trx: Trx, input: { chunkerVersion: string }) => {
          saved.push({ chunkerVersion: input.chunkerVersion });
          return {
            passageIds: [10],
            chunks: [{ chunkId: 20, passageId: 10, content: "text" }],
          };
        },
      } as unknown as PassageRepository,
      outbox: { append: async () => {} },
      documents: {
        setIndexStatus: async ({ status }) => {
          statuses.push(status);
        },
        switchCurrentVersion: async () => ({ previousVersionId: null }),
      },
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: { writePassages: async () => {} } as EvidenceWriter,
      gate,
    });

    await expect(
      service.buildVersion({
        versionId: version.versionId,
        publish: false,
        chunkerVersion: "heading-v1",
      }),
    ).rejects.toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:chunker.heading-v1",
    });
    expect(saved).toEqual([]);
    expect(statuses).toEqual([]);

    await service.buildVersion({ versionId: version.versionId, publish: false });
    disabled.delete("chunker.heading-v1");
    await service.buildVersion({
      versionId: version.versionId,
      publish: false,
      chunkerVersion: "heading-v1",
    });
    expect(saved.map((item) => item.chunkerVersion)).toEqual(["v3", "heading-v1"]);
    expect(statuses).toEqual(["indexing", "indexed", "indexing", "indexed"]);
    expect(calls).toEqual([
      [2, "chunker.heading-v1"],
      [2, "chunker.v3"],
      [2, "chunker.heading-v1"],
    ]);
  });

  it("publishes excel by switching current and emitting passage.created", async () => {
    const statuses: string[] = [];
    const switches: number[] = [];
    const events: EventEnvelope[] = [];
    const version: PassageVersionContext = {
      versionId: 7,
      documentId: 3,
      orgId: 1,
      namespaceId: 2,
      versionNo: 1,
      documentPublicId: "doc",
      versionPublicId: "ver",
      irUri: "",
      contentKind: "excel",
      parseStatus: "parsed",
      versionStatus: "active",
      indexStatus: "pending",
    };
    const service = new PassageService({
      db: fakeDb,
      storage: {} as never,
      repository: {
        findVersionContext: async () => version,
      } as unknown as PassageRepository,
      outbox: {
        append: async (_trx, event) => {
          events.push(event);
        },
      },
      documents: {
        setIndexStatus: async ({ status }) => {
          statuses.push(status);
        },
        switchCurrentVersion: async (input) => {
          switches.push(input.versionId);
          return { previousVersionId: null };
        },
      },
      gateway: {} as ModelGatewayService,
      evidence: {} as EvidenceWriter,
    });
    await service.publishVersion({ versionId: version.versionId });
    expect(statuses).toEqual(["indexed"]);
    expect(switches).toEqual([7]);
    expect(events.map((event) => event.event_type)).toEqual(["passage.created"]);
  });
});
