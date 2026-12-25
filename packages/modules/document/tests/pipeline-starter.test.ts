import { describe, expect, it } from "vitest";
import type { Db, OutboxWriter } from "@corekg/framework";
import { DocumentService } from "../src/application/document-service.js";
import type {
  DocumentRepository,
  PipelineStarter,
} from "../src/application/ports.js";

type CreateDoc = Parameters<DocumentRepository["createDocument"]>;
type CreateVer = Parameters<DocumentRepository["createVersion"]>;
type CreateNode = Parameters<DocumentRepository["createNode"]>;
import type { Document, DocumentVersion } from "../src/domain/document.js";

const fakeTrx = {
  getExecutor() {
    return this;
  },
  withPlugins() {
    return this;
  },
  transformQuery(node: unknown) {
    return node;
  },
  compileQuery(node: unknown) {
    return node;
  },
  executeQuery: async () => ({ rows: [], numAffectedRows: 0n }),
};
const fakeDb = {
  transaction: () => ({
    execute: <T>(fn: (trx: typeof fakeTrx) => Promise<T>) => fn(fakeTrx),
  }),
} as unknown as Db;

const outbox: OutboxWriter = { append: async () => {} };
const storage = {
  put: async ({ key, body }: { key: string; body: Buffer }) => ({
    uri: `file:///${key}`,
    size: body.byteLength,
  }),
  get: async () => Buffer.alloc(0),
  delete: async () => {},
  signedUrl: async (key: string) => `file:///${key}`,
  keyOf: (uri: string) => uri.replace(/^file:\/\//, ""),
};

function makeRepo(): DocumentRepository {
  const documents: Document[] = [];
  const versions: DocumentVersion[] = [];
  let nextId = 1;
  return {
    findNodeByName: async () => undefined,
    createDocument: async (_trx: CreateDoc[0], input: CreateDoc[1]) => {
      const document: Document = {
        id: nextId++,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        sourceId: input.sourceId,
        title: input.title,
        mimeType: input.mimeType,
        currentVersionId: null,
        status: "active",
        deletedAt: null,
        createdAt: new Date(),
      };
      documents.push(document);
      return document;
    },
    createVersion: async (_trx: CreateVer[0], input: CreateVer[1]) => {
      const version: DocumentVersion = {
        id: nextId++,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        documentId: input.documentId,
        versionNo: input.versionNo,
        contentHash: input.contentHash,
        size: input.size,
        mimeType: input.mimeType,
        storageUri: input.storageUri,
        irUri: "",
        parserVersion: "",
        contentKind: "text",
        parseStatus: "uploaded",
        indexStatus: "pending",
        indexError: "",
        status: "active",
        parseError: "",
        createdAt: new Date(),
      };
      versions.push(version);
      return version;
    },
    createNode: async (_trx: CreateNode[0], input: CreateNode[1]) => ({
      id: nextId++,
      publicId: input.publicId,
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      documentId: input.documentId,
      parentId: input.parentId,
      name: input.name,
      isDir: input.isDir,
      sort: 0,
      deletedAt: null,
      createdAt: new Date(),
    }),
    findDocumentById: async (id: number) => documents.find((doc) => doc.id === id),
    findDocumentAnyStatus: async (_orgId: number, _spaceId: number, publicId: string) =>
      documents.find((doc) => doc.publicId === publicId),
    findVersionByHash: async () => undefined,
    findVersionByNamespaceHash: async () => undefined,
    listVersions: async () => versions,
    listDocuments: async () => documents,
  } as unknown as DocumentRepository;
}

const upload = {
  orgId: 1,
  namespaceId: 2,
  actorId: 3,
  parentId: null,
  title: "notes.txt",
  fileName: "notes.txt",
  mimeType: "text/plain",
  body: Buffer.from("hello"),
};

describe("DocumentService pipeline starter", () => {
  it("starts an initial pipeline run for create and addVersion", async () => {
    const started: Parameters<PipelineStarter["start"]>[0][] = [];
    const starter: PipelineStarter = {
      start: async (input) => {
        started.push(input);
        return { runPublicId: `run-${started.length}`, runId: started.length };
      },
    };
    const service = new DocumentService({
      db: fakeDb,
      repository: makeRepo(),
      storage,
      outbox,
      pipelineStarter: starter,
    });
    const created = await service.create(upload);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      orgId: 1,
      namespaceId: 2,
      documentId: created.document.id,
      versionId: created.version.id,
      contentKind: "text",
      fileName: "notes.txt",
      origin: "initial",
      idempotencyKey: "initial",
      actorId: 3,
    });
    expect(created.runId).toBe("run-1");

    const added = await service.addVersion(1, 2, created.document.publicId, {
      actorId: 3,
      fileName: "data.csv",
      mimeType: "text/csv",
      body: Buffer.from("a,b\n1,2\n"),
    });
    expect(started).toHaveLength(2);
    expect(started[1]).toMatchObject({
      contentKind: "excel",
      fileName: "data.csv",
      origin: "initial",
      idempotencyKey: "initial",
      actorId: 3,
    });
    expect(added.runId).toBe("run-2");
  });

  it("passes the reparse actor into the pipeline start", async () => {
    const started: Parameters<PipelineStarter["start"]>[0][] = [];
    const starter: PipelineStarter = {
      start: async (input) => {
        started.push(input);
        return { runPublicId: `run-${started.length}`, runId: started.length };
      },
    };
    const service = new DocumentService({
      db: fakeDb,
      repository: makeRepo(),
      storage,
      outbox,
      pipelineStarter: starter,
    });
    const created = await service.create(upload);
    started.length = 0;
    const reparsed = await service.reparse({
      orgId: 1,
      namespaceId: 2,
      actorId: 9,
      publicId: created.document.publicId,
    });
    expect(reparsed.runId).toBe("run-1");
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      origin: "reparse",
      versionId: created.version.id,
      actorId: 9,
    });
  });
});
