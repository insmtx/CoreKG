import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createId, type PutStreamInput, type PutObjectResult } from "@corekg/framework";
import { CatalogService, PostgresCatalogRepository, type CatalogServicePort } from "@corekg/catalog";
import { LocalObjectStorage } from "@corekg/integrations";
import {
  FileService,
  PostgresStorageRepository,
  type FileRepository,
  type PutFileInput,
  type StorageFile,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

async function* chunksOf(payload: Buffer, size = 1024): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < payload.length; i += size) {
    yield new Uint8Array(payload.subarray(i, i + size));
  }
}

async function collect(body: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of body) {
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

/** Tracks every key written/deleted so compensation paths are observable. */
class TrackingStorage extends LocalObjectStorage {
  readonly putKeys: string[] = [];
  readonly deletedKeys: string[] = [];

  override async putStream(input: PutStreamInput): Promise<PutObjectResult> {
    const result = await super.putStream(input);
    this.putKeys.push(input.key);
    return result;
  }

  override async delete(key: string): Promise<void> {
    this.deletedKeys.push(key);
    await super.delete(key);
  }
}

describeDb("storage file service", () => {
  const db = useTestDb();
  let dir = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "corekg-storage-test-"));
  });
  afterAll(async () => {
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  });

  async function fixture(
    opts: { catalog?: CatalogServicePort | null; storage?: LocalObjectStorage } = {},
  ) {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${createId()}, ${orgId}, 'alpha') returning id
    `.execute(db());
    const namespaceId = Number(ns.rows[0]?.id);

    const catalog =
      opts.catalog === null
        ? undefined
        : (opts.catalog ??
          new CatalogService({ db: db(), repository: new PostgresCatalogRepository(db()) }));
    const storage = opts.storage ?? new LocalObjectStorage(dir);
    const service = new FileService({
      db: db(),
      repository: new PostgresStorageRepository(db()),
      storage,
      ...(catalog === undefined ? {} : { catalog }),
    });
    const file = async (overrides: Partial<PutFileInput> = {}): Promise<StorageFile> =>
      service.putFile({
        orgId,
        namespaceId,
        ownerKind: "platform",
        ownerKey: "document",
        purpose: "source",
        filename: "a.bin",
        contentType: "application/octet-stream",
        mediaKind: "other",
        body: Buffer.from("payload"),
        ...overrides,
      });
    const rowCount = async (table: string, where: string): Promise<number> => {
      const rows = await sql<{ n: string }>`
        select count(*)::text as n from ${sql.id(table)}
        where org_id = ${orgId} and ${sql.raw(where)}
      `.execute(db());
      return Number(rows.rows[0]?.n);
    };
    return { orgId, namespaceId, service, storage, file, rowCount };
  }

  it("putFile streams the object and open returns identical bytes", async () => {
    const { orgId, namespaceId, service, file, rowCount } = await fixture();
    const payload = randomBytes(5000);
    const saved = await file({ body: chunksOf(payload), filename: "blob.BIN", sensitivity: "public" });

    expect(saved).not.toHaveProperty("storageUri");
    expect(saved).not.toHaveProperty("storage_uri");
    expect(saved.sha256).toBe(createHash("sha256").update(payload).digest("hex"));
    expect(saved.sizeBytes).toBe(payload.byteLength);
    expect(saved.mediaKind).toBe("other");
    expect(saved.retentionClass).toBe("generic_file");
    expect(saved.status).toBe("active");
    expect(saved.publicId).toHaveLength(12);

    const uriRows = await sql<{ storage_uri: string }>`
      select storage_uri from storage_files where org_id = ${orgId} and public_id = ${saved.publicId}
    `.execute(db());
    expect(uriRows.rows[0]?.storage_uri).toContain(
      `/org/${orgId}/ns/${namespaceId}/files/platform/document/source/${saved.publicId}.bin`,
    );
    expect(await rowCount("storage_files", "status = 'active'")).toBe(1);

    const stream = await service.open({ orgId, namespaceId, publicId: saved.publicId });
    expect(await collect(stream.body)).toEqual(payload);
    const ranged = await service.open(
      { orgId, namespaceId, publicId: saved.publicId },
      { start: 10, end: 19 },
    );
    expect(await collect(ranged.body)).toEqual(payload.subarray(10, 20));

    const url = await service.signedUrl({ orgId, namespaceId, publicId: saved.publicId }, 60);
    expect(url).toContain(saved.publicId);

    expect(await rowCount("audit_logs", "action = 'storage.file.created'")).toBe(1);
    const events = await sql<{ n: string }>`
      select count(*)::text as n from outbox_events
      where event_type = 'storage.file.created' and payload ->> 'file_public_id' = ${saved.publicId}
    `.execute(db());
    expect(Number(events.rows[0]?.n)).toBe(1);
  });

  it("rejects unsafe ownerKey and purpose before writing anything", async () => {
    const { file, rowCount } = await fixture();
    for (const bad of ["../escape", "a/b", "bad key", "..", "x".repeat(129)]) {
      await expect(file({ ownerKey: bad })).rejects.toMatchObject({ code: "invalid_argument" });
    }
    await expect(file({ purpose: "bad/../purpose" })).rejects.toMatchObject({
      code: "invalid_argument",
    });
    // Runtime guard for callers crossing the typed boundary (HTTP payloads).
    await expect(file({ sensitivity: "secret" as never })).rejects.toMatchObject({
      code: "invalid_argument",
    });
    expect(await rowCount("storage_files", "status = 'active'")).toBe(0);
  });

  it("softDelete hides the file from get/open/list and records audit and event", async () => {
    const { orgId, namespaceId, service, file, rowCount } = await fixture();
    const saved = await file();
    await service.softDelete({ orgId, namespaceId, publicId: saved.publicId });

    expect(await rowCount("storage_files", "status = 'deleted'")).toBe(1);
    await expect(
      service.getFile({ orgId, namespaceId, publicId: saved.publicId }),
    ).rejects.toMatchObject({ code: "storage_file_not_found", status: 404 });
    await expect(
      service.open({ orgId, namespaceId, publicId: saved.publicId }),
    ).rejects.toMatchObject({ code: "storage_file_not_found", status: 404 });
    const listed = await service.listFiles({
      orgId,
      namespaceId,
      sensitivityLevels: ["public", "internal", "confidential", "restricted"],
      restrictedAllowIds: [],
      limit: 10,
      offset: 0,
    });
    expect(listed.map((f) => f.publicId)).not.toContain(saved.publicId);
    expect(await rowCount("audit_logs", "action = 'storage.file.deleted'")).toBe(1);
    const events = await sql<{ n: string }>`
      select count(*)::text as n from outbox_events
      where event_type = 'storage.file.deleted' and payload ->> 'file_public_id' = ${saved.publicId}
    `.execute(db());
    expect(Number(events.rows[0]?.n)).toBe(1);
  });

  it("listFiles pushes owner and sensitivity filters down to SQL", async () => {
    const { orgId, namespaceId, service, file } = await fixture();
    const publicFile = await file({ sensitivity: "public", purpose: "p1" });
    const internalFile = await file({ purpose: "p2" });
    const confidentialFile = await file({ sensitivity: "confidential", purpose: "p3" });
    const restrictedFile = await file({ sensitivity: "restricted", purpose: "p4" });
    const pluginFile = await file({
      ownerKind: "plugin",
      ownerKey: "plugin-a",
      purpose: "data",
      sensitivity: "restricted",
    });
    const list = (overrides: {
      sensitivityLevels: ("public" | "internal" | "confidential" | "restricted")[];
      restrictedAllowIds?: number[];
      ownerKind?: "platform" | "plugin";
      ownerKey?: string;
    }) =>
      service.listFiles({
        orgId,
        namespaceId,
        restrictedAllowIds: [],
        limit: 50,
        offset: 0,
        ...overrides,
      });

    const base = await list({ sensitivityLevels: ["public", "internal"] });
    expect(base.map((f) => f.publicId).sort()).toEqual(
      [publicFile.publicId, internalFile.publicId].sort(),
    );
    expect(base[0]).not.toHaveProperty("storageUri");

    const withConfidential = await list({
      sensitivityLevels: ["public", "internal", "confidential"],
    });
    expect(withConfidential.map((f) => f.publicId).sort()).toEqual(
      [publicFile.publicId, internalFile.publicId, confidentialFile.publicId].sort(),
    );

    const widened = await list({
      sensitivityLevels: ["public", "internal"],
      restrictedAllowIds: [restrictedFile.id],
    });
    expect(widened.map((f) => f.publicId).sort()).toEqual(
      [publicFile.publicId, internalFile.publicId, restrictedFile.publicId].sort(),
    );

    const platformOnly = await list({
      sensitivityLevels: ["public", "internal", "confidential", "restricted"],
      restrictedAllowIds: [restrictedFile.id],
      ownerKind: "platform",
      ownerKey: "document",
    });
    expect(platformOnly.map((f) => f.publicId)).not.toContain(pluginFile.publicId);

    const pluginOnly = await list({
      sensitivityLevels: ["public", "internal", "confidential", "restricted"],
      ownerKind: "plugin",
    });
    expect(pluginOnly.map((f) => f.publicId)).toEqual([pluginFile.publicId]);
  });

  it("listFiles pushes filename and media_kind filters down and validates them", async () => {
    const { orgId, namespaceId, service, file } = await fixture();
    const csv = await file({ filename: "report.csv", contentType: "text/csv", mediaKind: "table" });
    const png = await file({ filename: "logo.png", contentType: "image/png", mediaKind: "image" });
    const base = {
      orgId,
      namespaceId,
      sensitivityLevels: [
        "public",
        "internal",
        "confidential",
        "restricted",
      ] as ("public" | "internal" | "confidential" | "restricted")[],
      restrictedAllowIds: [],
      limit: 50,
      offset: 0,
    };
    const byFilename = await service.listFiles({ ...base, filename: "report.csv" });
    expect(byFilename.map((f) => f.publicId)).toEqual([csv.publicId]);
    const byKind = await service.listFiles({ ...base, mediaKind: "image" });
    expect(byKind.map((f) => f.publicId)).toEqual([png.publicId]);
    const combined = await service.listFiles({ ...base, filename: "logo.png", mediaKind: "table" });
    expect(combined).toEqual([]);

    await expect(service.listFiles({ ...base, filename: "" })).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
    });
    await expect(service.listFiles({ ...base, filename: "x".repeat(513) })).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
    });
    await expect(
      service.listFiles({ ...base, mediaKind: "holo" as never }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });

  it("isolates plugin files by ownerKey and defaults retention to plugin_file", async () => {
    const { orgId, namespaceId, service, file } = await fixture();
    const pluginFile = await file({
      ownerKind: "plugin",
      ownerKey: "plugin-a",
      purpose: "data",
      filename: "d.json",
      contentType: "application/json",
      mediaKind: "text",
    });
    expect(pluginFile.retentionClass).toBe("plugin_file");

    const hostile = (method: "getFile" | "open" | "softDelete") =>
      service[method]({
        orgId,
        namespaceId,
        publicId: pluginFile.publicId,
        ownerKind: "plugin",
        ownerKey: "plugin-b",
      });
    await expect(hostile("getFile")).rejects.toMatchObject({ code: "storage_file_not_found" });
    await expect(hostile("open")).rejects.toMatchObject({ code: "storage_file_not_found" });
    await expect(hostile("softDelete")).rejects.toMatchObject({ code: "storage_file_not_found" });

    const listed = await service.listFiles({
      orgId,
      namespaceId,
      ownerKind: "plugin",
      ownerKey: "plugin-b",
      sensitivityLevels: ["public", "internal", "confidential", "restricted"],
      restrictedAllowIds: [],
      limit: 10,
      offset: 0,
    });
    expect(listed).toEqual([]);

    const own = await service.getFile({
      orgId,
      namespaceId,
      publicId: pluginFile.publicId,
      ownerKind: "plugin",
      ownerKey: "plugin-a",
    });
    expect(own.publicId).toBe(pluginFile.publicId);
    await service.softDelete({
      orgId,
      namespaceId,
      publicId: pluginFile.publicId,
      ownerKind: "plugin",
      ownerKey: "plugin-a",
    });
    await expect(
      service.getFile({
        orgId,
        namespaceId,
        publicId: pluginFile.publicId,
        ownerKind: "plugin",
        ownerKey: "plugin-a",
      }),
    ).rejects.toMatchObject({ code: "storage_file_not_found" });
  });

  it("registerDerivative inherits the file sensitivity and writes object, row and event", async () => {
    const { orgId, namespaceId, service, storage, file, rowCount } = await fixture();
    const original = await file({ sensitivity: "confidential" });
    const png = Buffer.from("fake-png-bytes");

    const derivative = await service.registerDerivative({
      orgId,
      namespaceId,
      filePublicId: original.publicId,
      derivativeKind: "thumbnail",
      body: png,
      mimeType: "image/png",
      metadata: { width: 64 },
    });
    expect(derivative.sensitivity).toBe("confidential");
    expect(derivative).not.toHaveProperty("storageUri");
    expect(derivative.sizeBytes).toBe(png.byteLength);
    expect(derivative.filePublicId).toBe(original.publicId);
    expect(derivative.derivativeKind).toBe("thumbnail");

    const rows = await sql<{ storage_uri: string; size_bytes: string }>`
      select storage_uri, size_bytes::text from media_derivatives
      where org_id = ${orgId} and public_id = ${derivative.publicId}
    `.execute(db());
    expect(rows.rows).toHaveLength(1);
    const uri = rows.rows[0]?.storage_uri ?? "";
    expect(await storage.get(storage.keyOf(uri))).toEqual(png);
    expect(Number(rows.rows[0]?.size_bytes)).toBe(png.byteLength);

    expect(await rowCount("audit_logs", "action = 'storage.derivative.created'")).toBe(1);
    const events = await sql<{ n: string }>`
      select count(*)::text as n from outbox_events
      where event_type = 'storage.derivative.created' and payload ->> 'file_public_id' = ${original.publicId}
    `.execute(db());
    expect(Number(events.rows[0]?.n)).toBe(1);

    await service.softDelete({ orgId, namespaceId, publicId: original.publicId });
    await expect(
      service.registerDerivative({
        orgId,
        namespaceId,
        filePublicId: original.publicId,
        derivativeKind: "preview",
        body: png,
        mimeType: "text/html",
      }),
    ).rejects.toMatchObject({ code: "storage_file_not_found" });
  });

  it("registerBundle creates a file_bundle catalog asset with inherited max sensitivity", async () => {
    const { orgId, namespaceId, service, file } = await fixture();
    const publicFile = await file({ sensitivity: "public" });
    const confidentialFile = await file({ sensitivity: "confidential" });

    const asset = await service.registerBundle({
      orgId,
      namespaceId,
      displayName: "pack",
      filePublicIds: [publicFile.publicId, confidentialFile.publicId],
      createdBy: 0,
    });
    expect(asset.assetType).toBe("file_bundle");
    expect(asset.ownerModule).toBe("storage");
    expect(asset.ownerKey).toHaveLength(12);
    expect(asset.sensitivity).toBe("confidential");
    expect(asset.metadata.file_public_ids).toEqual([publicFile.publicId, confidentialFile.publicId]);

    await expect(
      service.registerBundle({
        orgId,
        namespaceId,
        displayName: "bad",
        filePublicIds: ["missing-id-1"],
        createdBy: 0,
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      service.registerBundle({
        orgId,
        namespaceId,
        displayName: "empty",
        filePublicIds: [],
        createdBy: 0,
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
  });

  it("registerBundle throws when no catalog port is injected", async () => {
    const { orgId, namespaceId, service, file } = await fixture({ catalog: null });
    const saved = await file();
    await expect(
      service.registerBundle({
        orgId,
        namespaceId,
        displayName: "pack",
        filePublicIds: [saved.publicId],
        createdBy: 0,
      }),
    ).rejects.toMatchObject({ code: "catalog_not_configured" });
  });

  it("putFile leaves no row when the object write fails", async () => {
    class FailingPutStorage extends LocalObjectStorage {
      override async putStream(): Promise<PutObjectResult> {
        throw new Error("disk full");
      }
    }
    const { namespaceId, file, rowCount } = await fixture({
      storage: new FailingPutStorage(dir),
    });
    await expect(file()).rejects.toThrow("disk full");
    expect(await rowCount("storage_files", "status = 'active'")).toBe(0);
    expect(namespaceId).toBeGreaterThan(0);
  });

  it("putFile deletes the object when the database write fails", async () => {
    class FailingInsertRepository extends PostgresStorageRepository {
      override async insertFile(): Promise<never> {
        throw new Error("db down");
      }
    }
    const storage = new TrackingStorage(dir);
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${createId()}, ${orgId}, 'alpha') returning id
    `.execute(db());
    const namespaceId = Number(ns.rows[0]?.id);
    const repository: FileRepository = new FailingInsertRepository(db());
    const service = new FileService({ db: db(), repository, storage });

    await expect(
      service.putFile({
        orgId,
        namespaceId,
        ownerKind: "platform",
        ownerKey: "document",
        purpose: "source",
        filename: "a.bin",
        contentType: "application/octet-stream",
        mediaKind: "other",
        body: Buffer.from("payload"),
      }),
    ).rejects.toThrow("db down");
    expect(storage.putKeys).toHaveLength(1);
    expect(storage.deletedKeys).toEqual(storage.putKeys);
    expect(storage.putKeys[0]).toMatch(
      new RegExp(`^org/${orgId}/ns/${namespaceId}/files/platform/document/source/[0-9A-Za-z]{12}\\.bin$`),
    );
    const rows = await sql<{ n: string }>`
      select count(*)::text as n from storage_files where org_id = ${orgId}
    `.execute(db());
    expect(Number(rows.rows[0]?.n)).toBe(0);
  });

  it("putTableSnapshot stores the JSON table and discardTableSnapshot hard-deletes object and row", async () => {
    const storage = new TrackingStorage(dir);
    const { orgId, namespaceId, service } = await fixture({ storage });
    const saved = await service.putTableSnapshot({
      orgId,
      namespaceId,
      ownerKey: "query",
      purpose: "saved_result",
      filename: "query-run-abc123.JSON",
      columns: ["id", "name"],
      rows: [["1", null], ["2", "x"]],
      sensitivity: "confidential",
      createdBy: 7,
    });
    expect(saved.fileId).toBeGreaterThan(0);
    expect(saved.filePublicId).toHaveLength(12);

    const rows = await sql<Record<string, unknown>>`
      select * from storage_files where id = ${saved.fileId}
    `.execute(db());
    expect(rows.rows[0]).toMatchObject({
      owner_kind: "platform",
      owner_key: "query",
      purpose: "saved_result",
      media_kind: "table",
      mime_type: "application/json",
      retention_class: "saved_query_result",
      sensitivity: "confidential",
      status: "active",
    });

    const key = `org/${orgId}/ns/${namespaceId}/files/platform/query/saved_result/${saved.filePublicId}.json`;
    expect(JSON.parse((await storage.get(key)).toString("utf8"))).toEqual({
      columns: ["id", "name"],
      rows: [["1", null], ["2", "x"]],
    });

    await service.discardTableSnapshot({ orgId, namespaceId, filePublicId: saved.filePublicId });
    expect(storage.deletedKeys).toEqual([key]);
    const left = await sql<{ n: string }>`
      select count(*)::text as n from storage_files where id = ${saved.fileId}
    `.execute(db());
    expect(Number(left.rows[0]?.n)).toBe(0);
    await expect(storage.get(key)).rejects.toThrow();
    // compensation is idempotent: an unknown or out-of-scope id is a no-op
    await expect(
      service.discardTableSnapshot({ orgId, namespaceId, filePublicId: "missing1234567" }),
    ).resolves.toBeUndefined();
  });

  it("discardTableSnapshot never touches files outside the platform/query/saved_result scope", async () => {
    const storage = new TrackingStorage(dir);
    const { orgId, namespaceId, service, file } = await fixture({ storage });
    const other = await file({ filename: "keep.bin" });
    const foreign = await service.putTableSnapshot({
      orgId,
      namespaceId: namespaceId + 1_000_000,
      ownerKey: "query",
      purpose: "saved_result",
      filename: "query-run-x.json",
      columns: ["a"],
      rows: [["1"]],
      createdBy: 7,
    });

    await service.discardTableSnapshot({ orgId, namespaceId, filePublicId: other.publicId });
    await service.discardTableSnapshot({ orgId, namespaceId, filePublicId: foreign.filePublicId });
    expect(storage.deletedKeys).toEqual([]);
    const active = await sql<{ n: string }>`
      select count(*)::text as n from storage_files
      where org_id = ${orgId} and status = 'active'
    `.execute(db());
    expect(Number(active.rows[0]?.n)).toBe(2);
  });
});
