import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import { type Db, type OutboxWriter } from "@corekg/framework";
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
    const publishCalls: string[] = [];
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
      countRunPassages: async () => 1,
      lockVersionForPublish: async () => {
        publishCalls.push("lock");
        return {
          generation: 2,
          publishedRunId: null,
          contentKind: "text",
          parseStatus: "parsed",
          versionStatus: "active",
        };
      },
      findRunForPublish: async () => {
        publishCalls.push("fence");
        return { status: "running", fenceToken: 2, documentVersionId: version.versionId };
      },
      activateRunPassages: async () => {
        publishCalls.push("activate");
      },
      findRunPassagesForEvidence: async () => {
        publishCalls.push("evidence-read");
        return [{ passageId: 10, content: "reimbursement policy text", blockId: "b1", page: 1 }];
      },
    } as unknown as PassageRepository;
    const storage = {
      get: async () => Buffer.from(JSON.stringify(irOf(version.versionId))),
      keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
    };
    const documents: DocumentIndexPort = {
      setIndexStatus: async ({ status }) => {
        statuses.push(status);
      },
      markPublishedInTransaction: async () => {
        publishCalls.push("mark-published");
      },
      switchCurrentVersion: async (input) => {
        switches.push({
          versionId: input.versionId,
          embeddingProfileId: input.embeddingProfileId,
          auditAction: input.audit?.action,
          auditReason: input.audit?.reason,
        });
        await input.beforeSwitch?.({} as Trx);
        publishCalls.push("switch");
        await input.onSwitched?.({} as Trx, { previousVersionId: null });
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
      externalOperations: { execute: async (_input, action) => action() },
      storage: storage as never,
      repository,
      outbox,
      documents,
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: {
        writePassages: async () => {
          publishCalls.push("evidence-write");
        },
        invalidateVersionPassages: async () => {
          publishCalls.push("evidence-invalidate");
          return 0;
        },
      } as EvidenceWriter,
    });

    const built = await service.buildVersion({ versionId: version.versionId, publish: false });
    expect(built.passageCount).toBe(1);
    expect(statuses).toEqual(["indexing", "indexed"]);
    expect(switches).toEqual([]);
    expect(events).toEqual([]);
    publishCalls.length = 0;

    await service.publishVersion({
      versionId: version.versionId,
      actorId: 9,
      pipeline: { runId: 7, stepNo: 3, attemptNo: 1 },
    });
    expect(switches).toEqual([
      {
        versionId: version.versionId,
        embeddingProfileId: null,
        auditAction: "passage.publish",
        auditReason: "passage.publish",
      },
    ]);
    expect(publishCalls).toEqual([
      "lock",
      "fence",
      "activate",
      "evidence-invalidate",
      "evidence-read",
      "evidence-write",
      "mark-published",
      "switch",
    ]);
    expect(events.map((event) => event.event_type)).toEqual([
      "document.published",
      "passage.created",
    ]);
    expect(events[0]!.payload).toEqual({ document_id: "3", version_id: "4", run_id: "7" });
    expect(events[1]!.payload).toMatchObject({ document_version_id: "4", passage_count: 1 });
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
      externalOperations: { execute: async (_input, action) => action() },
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
        markPublishedInTransaction: async () => {},
        switchCurrentVersion: async () => ({ previousVersionId: null }),
      },
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: {
        writePassages: async () => {},
        invalidateVersionPassages: async () => 0,
      } as EvidenceWriter,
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
      externalOperations: { execute: async (_input, action) => action() },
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
        markPublishedInTransaction: async () => {},
        switchCurrentVersion: async (input) => {
          switchInput = { versionId: input.versionId, allowSuperseded: input.allowSuperseded };
          return { previousVersionId: 8 };
        },
      },
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: {
        writePassages: async () => {},
        invalidateVersionPassages: async () => 0,
      } as EvidenceWriter,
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
      externalOperations: { execute: async (_input, action) => action() },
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
        markPublishedInTransaction: async () => {},
        switchCurrentVersion: async (input) => {
          await input.onSwitched?.({} as Trx, {
            previousVersionId: version.versionId,
          });
          return { previousVersionId: version.versionId };
        },
      },
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: {
        writePassages: async () => {},
        invalidateVersionPassages: async () => 0,
      } as EvidenceWriter,
    });

    await service.buildVersion({ versionId: version.versionId });
    expect(invalidated).toEqual([]);
    expect(events.map((event) => event.event_type)).toEqual([
      "document.published",
      "passage.created",
    ]);
    expect(events[0]!.payload).toEqual({ document_id: "6", version_id: "8" });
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
      externalOperations: { execute: async (_input, action) => action() },
      storage: {
        get: async () => Buffer.from(JSON.stringify(irOf(version.versionId))),
        keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
      } as never,
      repository,
      outbox: { append: async () => {} },
      documents: {
        setIndexStatus: async () => {},
        markPublishedInTransaction: async () => {},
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
      evidence: {
        writePassages: async () => {},
        invalidateVersionPassages: async () => 0,
      } as EvidenceWriter,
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
      externalOperations: { execute: async (_input, action) => action() },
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
        markPublishedInTransaction: async () => {},
        switchCurrentVersion: async (input) => {
          switches.push(input.versionId);
          await input.onSwitched?.({} as Trx, { previousVersionId: null });
          return { previousVersionId: null };
        },
      },
      gateway: {} as ModelGatewayService,
      evidence: {} as EvidenceWriter,
    });
    await service.publishVersion({ versionId: version.versionId });
    expect(statuses).toEqual(["indexed"]);
    expect(switches).toEqual([7]);
    expect(events.map((event) => event.event_type)).toEqual([
      "document.published",
      "passage.created",
    ]);
    expect(events[0]!.payload).toEqual({ document_id: "3", version_id: "7" });
  });

  it("staged builds write run-scoped rows without touching version state", async () => {
    const version: PassageVersionContext = {
      versionId: 11,
      documentId: 8,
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
    const statuses: string[] = [];
    const saveInputs: Array<{ runId?: number | null | undefined; status?: string | undefined }> =
      [];
    const evidenceCalls: string[] = [];
    const switches: number[] = [];
    let irAvailable = true;
    const service = new PassageService({
      db: fakeDb,
      externalOperations: { execute: async (_input, action) => action() },
      storage: {
        get: async () => {
          if (!irAvailable) {
            throw new Error("storage_down");
          }
          return Buffer.from(JSON.stringify(irOf(version.versionId)));
        },
        keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
      } as never,
      repository: {
        findVersionContext: async () => version,
        saveVersion: async (_trx: Trx, input: { runId?: number | null; status?: string }) => {
          saveInputs.push({ runId: input.runId, status: input.status });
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
        markPublishedInTransaction: async () => {},
        switchCurrentVersion: async (input) => {
          switches.push(input.versionId);
          return { previousVersionId: null };
        },
      },
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: {
        writePassages: async () => {
          evidenceCalls.push("write");
        },
        invalidateVersionPassages: async () => {
          evidenceCalls.push("invalidate");
          return 0;
        },
      } as EvidenceWriter,
    });

    const built = await service.buildVersion({
      versionId: version.versionId,
      publish: false,
      runId: 7,
    });
    expect(built.passageCount).toBe(1);
    expect(saveInputs).toEqual([{ runId: 7, status: "staged" }]);
    expect(statuses).toEqual([]);
    expect(evidenceCalls).toEqual([]);
    expect(switches).toEqual([]);

    irAvailable = false;
    await expect(
      service.buildVersion({ versionId: version.versionId, publish: false, runId: 7 }),
    ).rejects.toThrow("storage_down");
    expect(statuses).toEqual([]);
  });

  it("refuses a staged rebuild for an already-published run", async () => {
    const version: PassageVersionContext = {
      versionId: 13,
      documentId: 10,
      orgId: 1,
      namespaceId: 2,
      versionNo: 1,
      documentPublicId: "doc",
      versionPublicId: "ver",
      irUri: "file:///ir.json",
      contentKind: "text",
      parseStatus: "parsed",
      versionStatus: "active",
      indexStatus: "indexed",
      publishedRunId: 7,
    };
    const saveInputs: Array<{ runId?: number | null | undefined; status?: string | undefined }> =
      [];
    const service = new PassageService({
      db: fakeDb,
      externalOperations: { execute: async (_input, action) => action() },
      storage: {
        get: async () => Buffer.from(JSON.stringify(irOf(version.versionId))),
        keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
      } as never,
      repository: {
        findVersionContext: async () => version,
        saveVersion: async (_trx: Trx, input: { runId?: number | null; status?: string }) => {
          saveInputs.push({ runId: input.runId, status: input.status });
          return { passageIds: [10], chunks: [] };
        },
      } as unknown as PassageRepository,
      outbox: { append: async () => {} },
      documents: {
        setIndexStatus: async () => {},
        markPublishedInTransaction: async () => {},
        switchCurrentVersion: async () => ({ previousVersionId: null }),
      },
      gateway: { primaryProfile: async () => undefined } as unknown as ModelGatewayService,
      evidence: {
        writePassages: async () => {},
        invalidateVersionPassages: async () => 0,
      } as EvidenceWriter,
    });

    await expect(
      service.buildVersion({ versionId: version.versionId, publish: false, runId: 7 }),
    ).rejects.toMatchObject({ code: "run_already_published", status: 409 });
    expect(saveInputs).toEqual([]);

    // A different run may still stage its own rows for the same version.
    await service.buildVersion({ versionId: version.versionId, publish: false, runId: 8 });
    expect(saveInputs).toEqual([{ runId: 8, status: "staged" }]);
  });

  it("rejects pipeline publish when the run fence is stale", async () => {
    const version: PassageVersionContext = {
      versionId: 12,
      documentId: 9,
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
    const calls: string[] = [];
    const service = new PassageService({
      db: fakeDb,
      externalOperations: { execute: async (_input, action) => action() },
      storage: {} as never,
      repository: {
        findVersionContext: async () => version,
        countRunPassages: async () => 1,
        lockVersionForPublish: async () => ({
          generation: 3,
          publishedRunId: null,
          contentKind: "text",
          parseStatus: "parsed",
          versionStatus: "active",
        }),
        findRunForPublish: async () => ({
          status: "running",
          fenceToken: 2,
          documentVersionId: version.versionId,
        }),
        activateRunPassages: async () => {
          calls.push("activate");
        },
      } as unknown as PassageRepository,
      outbox: { append: async () => {} },
      documents: {
        setIndexStatus: async () => {},
        markPublishedInTransaction: async () => {
          calls.push("mark-published");
        },
        switchCurrentVersion: async (input) => {
          await input.beforeSwitch?.({} as Trx);
          calls.push("switch");
          return { previousVersionId: null };
        },
      },
      gateway: {} as ModelGatewayService,
      evidence: {} as EvidenceWriter,
    });

    await expect(
      service.publishVersion({
        versionId: version.versionId,
        pipeline: { runId: 7, stepNo: 3, attemptNo: 1 },
      }),
    ).rejects.toMatchObject({ code: "run_superseded" });
    expect(calls).toEqual([]);
  });
});
