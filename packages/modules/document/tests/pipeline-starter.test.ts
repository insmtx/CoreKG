import { describe, expect, it } from "vitest";
import type { Db, ObjectStoragePort, OutboxWriter } from "@corekg/framework";
import { DocumentService } from "../src/application/document-service.js";
import { PublishService } from "../src/application/publish-service.js";
import type {
  DocumentRepository,
  PipelineStarter,
  VersionPublisher,
} from "../src/application/ports.js";
import type { Document, DocumentVersion } from "../src/domain/document.js";

const document: Document = {
  id: 11,
  publicId: "doc_11",
  orgId: 1,
  spaceId: 2,
  sourceId: null,
  title: "a.txt",
  mimeType: "text/plain",
  currentVersionId: null,
  status: "active",
  deletedAt: null,
  createdAt: new Date(0),
};

const version: DocumentVersion = {
  id: 22,
  publicId: "ver_22",
  orgId: 1,
  spaceId: 2,
  documentId: 11,
  versionNo: 1,
  contentHash: "hash",
  size: 5,
  mimeType: "text/plain",
  storageUri: "file://key",
  irUri: "",
  parserVersion: "",
  contentKind: "text",
  parseStatus: "uploaded",
  indexStatus: "pending",
  indexError: "",
  status: "active",
  parseError: "",
  createdAt: new Date(0),
};

/** In-memory stand-ins so this stays a unit test: no database required. */
function harness(starter?: PipelineStarter) {
  const enqueued: number[] = [];
  const repository = {
    findNodeByName: async () => undefined,
    createDocument: async () => document,
    createVersion: async () => version,
    createNode: async () => ({}),
  } as unknown as DocumentRepository;
  const trx = {
    getExecutor: () => ({
      transformQuery: (node: unknown) => node,
      compileQuery: (node: unknown) => node,
      executeQuery: async () => ({ rows: [] }),
    }),
  };
  const storage: ObjectStoragePort = {
    put: async ({ key, body }) => ({ uri: `file://${key}`, size: body.byteLength }),
    get: async () => Buffer.alloc(0),
    delete: async () => {},
    signedUrl: async (key) => key,
    keyOf: (uri) => uri,
  };
  const db = {
    transaction: () => ({ execute: async (fn: (t: unknown) => unknown) => fn(trx) }),
  } as unknown as Db;
  const service = new DocumentService({
    db,
    repository,
    storage,
    outbox: { append: async () => {} } as unknown as OutboxWriter,
    parseQueue: {
      enqueue: async ({ versionId }) => {
        enqueued.push(versionId);
      },
    },
    ...(starter === undefined ? {} : { pipelineStarter: starter }),
  });
  return { service, enqueued };
}

const upload = {
  orgId: 1,
  spaceId: 2,
  actorId: 0,
  parentId: null,
  title: "a.txt",
  fileName: "a.txt",
  mimeType: "text/plain",
  body: Buffer.from("hello"),
};

describe("DocumentService pipeline starter", () => {
  it("starts the pipeline instead of enqueueing parse when a starter is injected", async () => {
    const inputs: unknown[] = [];
    const { service, enqueued } = harness({
      start: async (input) => {
        inputs.push(input);
      },
    });

    const result = await service.create(upload);

    expect(inputs).toEqual([
      {
        orgId: 1,
        spaceId: 2,
        documentId: document.id,
        versionId: version.id,
        mimeType: "text/plain",
        fileName: "a.txt",
        contentKind: "text",
      },
    ]);
    expect(enqueued).toEqual([]);
    expect(result.document.id).toBe(document.id);
  });

  it("keeps the legacy parse queue path without a starter", async () => {
    const { service, enqueued } = harness();

    await service.create(upload);

    expect(enqueued).toEqual([version.id]);
  });
});

describe("PublishService", () => {
  it("delegates to the injected version publisher exactly once", async () => {
    const calls: unknown[] = [];
    const publisher: VersionPublisher = {
      publish: async (input) => {
        calls.push(input);
      },
    };
    const service = new PublishService({ publisher });

    await service.publish({ versionId: 22, actorId: 7 });

    expect(calls).toEqual([{ versionId: 22, actorId: 7 }]);
  });

  it("fails with publisher_unavailable when no publisher is wired", async () => {
    const service = new PublishService({});

    await expect(service.publish({ versionId: 22 })).rejects.toMatchObject({
      code: "publisher_unavailable",
      status: 503,
    });
  });
});
