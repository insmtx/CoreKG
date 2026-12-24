import { describe, expect, it } from "vitest";
import { AppError, type Db, type NamespacePluginGate } from "@corekg/framework";
import { SourceService } from "../src/application/source-service.js";
import { SyncService } from "../src/application/sync-service.js";
import {
  sourceApiManifest,
  sourceBusinessRecordManifest,
  sourceConfluenceManifest,
  sourceDatabaseManifest,
  sourceFileManifest,
  sourceGmailManifest,
  sourceGoogleDriveManifest,
  sourceManifests,
  sourceManualManifest,
  sourcePluginKey,
  sourceSlackManifest,
  sourceWebManifest,
} from "../src/index.js";
import type {
  DocumentIngestPort,
  SourceConnector,
  SourceRepository,
  SyncJobQueue,
} from "../src/application/ports.js";
import type { OutboxWriter } from "@corekg/framework";
import type { Source, SyncRecord } from "../src/domain/source.js";

// Everything in this file runs without a database: services are built with fakes.

const disabled: NamespacePluginGate = {
  isEnabled: async (_ns, key) => key !== "source.manual",
  isAnyEnabled: async (_ns, keys) => keys.some((key) => key !== "source.manual"),
  requireEnabled: async (_ns, key) => {
    if (key === "source.manual") {
      throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
    }
  },
};

const baseSource = (over: Partial<Source> = {}): Source => ({
  id: 1,
  publicId: "src_1",
  orgId: 10,
  namespaceId: 100,
  sourceType: "manual",
  name: "Manual source",
  config: {},
  syncMode: "manual",
  scheduleCron: "",
  syncStatus: "idle",
  lastSyncAt: null,
  status: "active",
  createdAt: new Date(),
  ...over,
});

interface RepoSpy {
  create: number;
  update: number;
  softDelete: number;
  syncRecords: number;
}

function fakeRepository(seed: Source[], spy: RepoSpy) {
  let store = [...seed];
  const nextId = () => store.length + 1;
  const repo: SourceRepository = {
    async create(input) {
      spy.create += 1;
      const source = baseSource({
        id: nextId(),
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        sourceType: input.sourceType,
        name: input.name,
        config: input.config,
        syncMode: input.syncMode,
        scheduleCron: input.scheduleCron,
      });
      store.push(source);
      return source;
    },
    async findById(id) {
      return store.find((item) => item.id === id);
    },
    async findByPublicId(orgId, publicId) {
      return store.find((item) => item.publicId === publicId && item.orgId === orgId);
    },
    async list(namespaceId) {
      return store.filter((item) => item.namespaceId === namespaceId && item.status !== "deleted");
    },
    async update(id, input) {
      spy.update += 1;
      const index = store.findIndex((item) => item.id === id);
      if (index < 0) {
        return undefined;
      }
      store[index] = { ...store[index]!, ...input } as Source;
      return store[index];
    },
    async softDelete(id) {
      spy.softDelete += 1;
      const index = store.findIndex((item) => item.id === id);
      if (index >= 0) {
        store[index] = { ...store[index]!, status: "deleted" };
      }
    },
    async setSyncState() {},
    async createSyncRecord(input) {
      spy.syncRecords += 1;
      return {
        id: 500,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        sourceId: input.sourceId,
        jobId: 0,
        mode: input.mode,
        startedAt: new Date(),
        finishedAt: null,
        result: "running",
        createdCount: 0,
        updatedCount: 0,
        deletedCount: 0,
        failedCount: 0,
        error: "",
        cursorBefore: input.cursorBefore,
        cursorAfter: null,
      } satisfies SyncRecord;
    },
    async findSyncRecord() {
      return undefined;
    },
    async attachJob() {},
    async finishSyncRecord() {},
    async getCursor() {
      return {};
    },
    async setCursor() {},
    async findVersionByHash() {
      return undefined;
    },
    async latestVersion() {
      return undefined;
    },
    async insertVersion(input) {
      return { ...input, documentPublicId: null } as never;
    },
    async listTrackedDocuments() {
      return [];
    },
  };
  return { repo, reset: (next: Source[]) => (store = [...next]) };
}

const fakeConnector = (type: SourceConnector["type"]): SourceConnector => ({
  type,
  validateConfig() {},
  async list() {
    return { items: [], nextCursor: null, exhausted: true };
  },
  async fetch() {
    return { bytes: Buffer.from("", "utf8"), mime: "text/plain" };
  },
});

const fakeJobs = (calls: { submit: number }): SyncJobQueue => ({
  async submit() {
    calls.submit += 1;
    return { created: true, job: { id: calls.submit } };
  },
});

const fakeDb = {
  transaction: () => ({ execute: async (fn: (trx: unknown) => Promise<unknown>) => fn({}) }),
} as unknown as Db;

const noDocuments: DocumentIngestPort = {
  async create() {
    throw new Error("not used");
  },
  async addVersion() {
    throw new Error("not used");
  },
  async delete() {},
};

describe("source plugin manifests", () => {
  const builtInManifests = [
    sourceFileManifest,
    sourceManualManifest,
    sourceWebManifest,
    sourceApiManifest,
    sourceBusinessRecordManifest,
  ];
  const externalManifests = [
    sourceConfluenceManifest,
    sourceGoogleDriveManifest,
    sourceGmailManifest,
    sourceSlackManifest,
  ];

  it("declares sourcePluginKey as source.<type>", () => {
    expect(sourcePluginKey("file")).toBe("source.file");
    expect(sourcePluginKey("manual")).toBe("source.manual");
    expect(sourcePluginKey("web")).toBe("source.web");
    expect(sourcePluginKey("api")).toBe("source.api");
    expect(sourcePluginKey("business_record")).toBe("source.business_record");
    expect(sourcePluginKey("database")).toBe("source.database");
    expect(sourcePluginKey("confluence")).toBe("source.confluence");
    expect(sourcePluginKey("google_drive")).toBe("source.google_drive");
    expect(sourcePluginKey("gmail")).toBe("source.gmail");
    expect(sourcePluginKey("slack")).toBe("source.slack");
  });

  it("matches each manifest key", () => {
    expect(sourceFileManifest.key).toBe("source.file");
    expect(sourceManualManifest.key).toBe("source.manual");
    expect(sourceWebManifest.key).toBe("source.web");
    expect(sourceApiManifest.key).toBe("source.api");
    expect(sourceBusinessRecordManifest.key).toBe("source.business_record");
    expect(sourceDatabaseManifest.key).toBe("source.database");
    expect(sourceConfluenceManifest.key).toBe("source.confluence");
    expect(sourceGoogleDriveManifest.key).toBe("source.google_drive");
    expect(sourceGmailManifest.key).toBe("source.gmail");
    expect(sourceSlackManifest.key).toBe("source.slack");
  });

  it("shares the common manifest shape", () => {
    for (const manifest of sourceManifests) {
      expect(manifest.version).toBe("1.0.0");
      expect(manifest.kinds).toContain("source");
      expect(manifest.resourceTypes).toContain("source");
      expect(manifest.inputs).toEqual([]);
      expect(manifest.outputs).toEqual([]);
    }
    expect(sourceManifests.map((item) => item.key).sort()).toEqual([
      "source.api",
      "source.business_record",
      "source.confluence",
      "source.database",
      "source.file",
      "source.gmail",
      "source.google_drive",
      "source.manual",
      "source.slack",
      "source.web",
    ]);
  });

  it("keeps built-in local sources enabled with an empty strict config", () => {
    for (const manifest of [...builtInManifests, sourceDatabaseManifest]) {
      expect(manifest.defaultEnabled).toBe(true);
      expect(manifest.configSchema.safeParse({}).success).toBe(true);
      expect(manifest.configSchema.safeParse({ extra: 1 }).success).toBe(false);
    }
  });

  it("keeps external connectors default-off and requires SOURCE_* credentials", () => {
    const samples: Record<string, Record<string, unknown>> = {
      "source.confluence": {
        base_url: "https://example.atlassian.net",
        token_ref: "SOURCE_CONFLUENCE_TOKEN",
      },
      "source.google_drive": { token_ref: "SOURCE_GOOGLE_DRIVE_TOKEN" },
      "source.gmail": { token_ref: "SOURCE_GMAIL_TOKEN" },
      "source.slack": {
        token_ref: "SOURCE_SLACK_TOKEN",
        channel_ids: ["C123"],
      },
    };
    for (const manifest of externalManifests) {
      expect(manifest.kinds).toEqual(["source"]);
      expect(manifest.resourceTypes).toEqual(["source"]);
      expect(manifest.secretRefs).toEqual(["token_ref"]);
      expect(manifest.ui).toBeUndefined();
      expect(manifest.defaultEnabled).toBe(false);
      expect(manifest.configSchema.safeParse({}).success).toBe(false);
      expect(manifest.configSchema.safeParse({ extra: 1 }).success).toBe(false);
      expect(
        manifest.configSchema.safeParse({ token_ref: "plaintext" }).success,
      ).toBe(false);
      expect(manifest.configSchema.safeParse(samples[manifest.key]).success).toBe(true);
    }
  });

  it("gives the database manifest capability kind, db_connection resource and dsn ref", () => {
    expect(sourceDatabaseManifest.kinds).toEqual(["source", "capability"]);
    expect(sourceDatabaseManifest.resourceTypes).toEqual(["source", "db_connection"]);
    expect(sourceDatabaseManifest.ui).toEqual({ entry: "database" });
    expect(sourceDatabaseManifest.secretRefs).toEqual(["dsn_ref"]);
  });

  it("keeps the non-database built-in manifests plain source kind", () => {
    for (const manifest of builtInManifests) {
      expect(manifest.kinds).toEqual(["source"]);
      expect(manifest.resourceTypes).toEqual(["source"]);
      expect(manifest.secretRefs).toBeUndefined();
      if (manifest.key === "source.file") {
        expect(manifest.ui).toEqual({ entry: "docs" });
      } else {
        expect(manifest.ui).toBeUndefined();
      }
    }
  });
});

describe("source service plugin gate", () => {
  const makeService = (gate?: NamespacePluginGate) => {
    const spy: RepoSpy = { create: 0, update: 0, softDelete: 0, syncRecords: 0 };
    const seeded = baseSource({ publicId: "src_1" });
    const { repo, reset } = fakeRepository([seeded], spy);
    const jobs = { submit: 0 };
    const service = new SourceService({
      db: fakeDb,
      repository: repo,
      connectors: new Map([
        ["manual", fakeConnector("manual")],
        ["file", fakeConnector("file")],
      ]),
      jobs: fakeJobs(jobs),
      ...(gate === undefined ? {} : { gate }),
    });
    return { service, spy, jobs, reset };
  };

  it("blocks create for a disabled plugin without touching the repository", async () => {
    const { service, spy } = makeService(disabled);
    await expect(
      service.create({
        orgId: 10,
        userId: 1,
        namespaceId: 100,
        values: { sourceType: "manual", name: "n", config: {} },
      }),
    ).rejects.toMatchObject({ status: 409, message: "plugin_disabled:source.manual" });
    expect(spy.create).toBe(0);
  });

  it("still lists existing sources when the plugin is disabled", async () => {
    const { service } = makeService(disabled);
    const items = await service.list(100);
    expect(items.map((item) => item.publicId)).toContain("src_1");
  });

  it("allows create for an enabled plugin", async () => {
    const { service, spy } = makeService(disabled);
    const created = await service.create({
      orgId: 10,
      userId: 1,
      namespaceId: 100,
      values: { sourceType: "file", name: "n", config: {} },
    });
    expect(created.sourceType).toBe("file");
    expect(spy.create).toBe(1);
  });

  it("blocks update, softDelete and sync for a disabled plugin", async () => {
    const { service, spy } = makeService(disabled);
    await expect(service.update(10, "src_1", { name: "renamed" })).rejects.toMatchObject({
      status: 409,
      message: "plugin_disabled:source.manual",
    });
    await expect(service.softDelete(10, "src_1")).rejects.toMatchObject({
      status: 409,
      message: "plugin_disabled:source.manual",
    });
    await expect(service.sync(10, "src_1")).rejects.toMatchObject({
      status: 409,
      message: "plugin_disabled:source.manual",
    });
    expect(spy.update).toBe(0);
    expect(spy.softDelete).toBe(0);
    expect(spy.syncRecords).toBe(0);
  });

  it("defaults to allow-all when no gate is provided", async () => {
    const { service, spy } = makeService(undefined);
    const created = await service.create({
      orgId: 10,
      userId: 1,
      namespaceId: 100,
      values: { sourceType: "manual", name: "n", config: {} },
    });
    expect(created.sourceType).toBe("manual");
    expect(spy.create).toBe(1);
    await expect(service.update(10, "src_1", { name: "renamed" })).resolves.toMatchObject({
      name: "renamed",
    });
  });
});

describe("sync service plugin gate", () => {
  it("finishes the record as plugin_disabled and never calls the connector", async () => {
    const record = {
      id: 500,
      publicId: "sync_1",
      orgId: 10,
      namespaceId: 100,
      sourceId: 1,
      jobId: 0,
      mode: "manual",
      startedAt: new Date(),
      finishedAt: null,
      result: "running",
      createdCount: 0,
      updatedCount: 0,
      deletedCount: 0,
      failedCount: 0,
      error: "",
      cursorBefore: { page: 7 },
      cursorAfter: null,
    } satisfies SyncRecord;
    const source = baseSource();
    let listCalls = 0;
    let syncStateCalls = 0;
    let finished: Parameters<SourceRepository["finishSyncRecord"]>[2] | undefined;
    let appended = 0;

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
      async setSyncState() {
        syncStateCalls += 1;
      },
    } as unknown as SourceRepository;

    const connector: SourceConnector = {
      ...fakeConnector("manual"),
      async list() {
        listCalls += 1;
        return { items: [], nextCursor: null, exhausted: true };
      },
    };
    const outbox = {
      async append() {
        appended += 1;
      },
    } as unknown as OutboxWriter;

    const sync = new SyncService({
      db: fakeDb,
      repository,
      connectors: new Map([["manual", connector]]),
      documents: noDocuments,
      outbox,
      gate: disabled,
    });
    await sync.run(record.id);

    expect(finished).toBeDefined();
    expect(finished!.result).toBe("failed");
    expect(finished!.error).toBe("plugin_disabled:source.manual");
    expect(finished!.createdCount).toBe(0);
    expect(finished!.updatedCount).toBe(0);
    expect(finished!.deletedCount).toBe(0);
    expect(finished!.failedCount).toBe(0);
    expect(finished!.cursorAfter).toEqual({ page: 7 });
    expect(listCalls).toBe(0);
    expect(syncStateCalls).toBe(0);
    expect(appended).toBe(1);
  });
});
