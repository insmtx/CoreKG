import { randomBytes } from "node:crypto";
import { join } from "node:path";
import multipart from "@fastify/multipart";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  pluginCollectionListResponseSchema,
  pluginCollectionResponseSchema,
  pluginDeletedResponseSchema,
  pluginFileListResponseSchema,
  pluginFileResponseSchema,
  pluginRecordQueryResponseSchema,
  pluginRecordResponseSchema,
} from "@corekg/contracts";
import {
  AppError,
  createDb,
  createPluginCatalog,
  createServer,
  destroyDb,
  runMigrations,
  type AppServer,
  type Db,
  type Logger,
  type ModuleContext,
  type NamespacePluginGate,
} from "@corekg/framework";
import {
  PluginRuntimeAuthenticatorService,
  createPluginModule,
  createPluginRuntimeDeniedAudit,
  registerPluginRuntimeRoutes,
  type PluginModuleServices,
  type PluginRuntimeDeniedAudit,
  type PluginRuntimeStoragePort,
  type PluginRuntimeStoragePrincipal,
  type RuntimeObjectStream,
  type RuntimeCollection,
  type RuntimeFile,
  type RuntimeRecord,
} from "../src/index.js";
import type { PluginRuntimePrincipal, PluginRuntimeScope } from "../src/domain/plugin-service.js";

const pid = (): string => randomBytes(6).toString("hex");
const ORG = 7;
const base = (ns: string): string => `/v3/plugin-runtime/v1/namespaces/${ns}`;

const scopeKey = (p: PluginRuntimeStoragePrincipal): string =>
  `${p.orgId}:${p.namespaceId}:${p.pluginKey}`;
const FILE_MISSING = (): AppError =>
  new AppError("storage_file_not_found", 404, "storage_file_not_found");
const COLLECTION_MISSING = (): AppError =>
  new AppError("plugin_collection_not_found", 404, "plugin_collection_not_found");
const RECORD_MISSING = (): AppError =>
  new AppError("plugin_record_not_found", 404, "plugin_record_not_found");

interface FakeFile extends RuntimeFile {
  bytes: Buffer;
}

interface FakeCollection extends RuntimeCollection {
  records: Map<string, RuntimeRecord>;
}

/** In-memory stand-in for the storage services, mirroring owner scoping + ranges. */
class FakeStorage implements PluginRuntimeStoragePort {
  quota = { maxBytes: 100 * 1024 * 1024, maxRecords: 10_000 };
  private readonly files = new Map<string, FakeFile[]>();
  private readonly collections = new Map<string, FakeCollection[]>();

  private fileList(principal: PluginRuntimeStoragePrincipal): FakeFile[] {
    const key = scopeKey(principal);
    let list = this.files.get(key);
    if (list === undefined) {
      list = [];
      this.files.set(key, list);
    }
    return list;
  }

  private colList(principal: PluginRuntimeStoragePrincipal): FakeCollection[] {
    const key = scopeKey(principal);
    let list = this.collections.get(key);
    if (list === undefined) {
      list = [];
      this.collections.set(key, list);
    }
    return list;
  }

  private findFile(principal: PluginRuntimeStoragePrincipal, publicId: string): FakeFile {
    const row = this.fileList(principal).find((f) => f.publicId === publicId && f.status === "active");
    if (row === undefined) throw FILE_MISSING();
    return row;
  }

  /** Drops the internal byte blob so callers only ever see public metadata. */
  private static toRow(file: FakeFile): RuntimeFile {
    return {
      publicId: file.publicId,
      filename: file.filename,
      mimeType: file.mimeType,
      mediaKind: file.mediaKind,
      sizeBytes: file.sizeBytes,
      sensitivity: file.sensitivity,
      status: file.status,
      createdAt: file.createdAt,
      updatedAt: file.updatedAt,
    };
  }

  private findCollection(principal: PluginRuntimeStoragePrincipal, publicId: string): FakeCollection {
    const row = this.colList(principal).find((c) => c.publicId === publicId);
    if (row === undefined) throw COLLECTION_MISSING();
    return row;
  }

  async putPluginFile(
    principal: PluginRuntimeStoragePrincipal,
    input: Parameters<PluginRuntimeStoragePort["putPluginFile"]>[1],
  ): Promise<RuntimeFile> {
    const chunks: Buffer[] = [];
    if (Buffer.isBuffer(input.body)) {
      chunks.push(input.body);
    } else {
      for await (const chunk of input.body) {
        chunks.push(Buffer.from(chunk));
      }
    }
    const bytes = Buffer.concat(chunks);
    const row: FakeFile = {
      publicId: `f_${pid()}`,
      filename: input.filename,
      mimeType: input.contentType,
      mediaKind: input.mediaKind,
      sizeBytes: bytes.byteLength,
      sensitivity: input.sensitivity ?? "internal",
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
      bytes,
    };
    this.fileList(principal).push(row);
    return FakeStorage.toRow(row);
  }

  async getPluginFile(principal: PluginRuntimeStoragePrincipal, publicId: string): Promise<RuntimeFile> {
    return FakeStorage.toRow(this.findFile(principal, publicId));
  }

  async listPluginFiles(
    principal: PluginRuntimeStoragePrincipal,
    filter?: { limit?: number; offset?: number },
  ): Promise<RuntimeFile[]> {
    const limit = filter?.limit ?? 50;
    const offset = filter?.offset ?? 0;
    return this.fileList(principal)
      .filter((f) => f.status === "active")
      .slice(offset, offset + limit)
      .map((f) => FakeStorage.toRow(f));
  }

  async openPluginFile(
    principal: PluginRuntimeStoragePrincipal,
    publicId: string,
    range?: { start: number; end?: number },
  ): Promise<RuntimeObjectStream> {
    const file = this.findFile(principal, publicId);
    const size = file.bytes.byteLength;
    if (range === undefined) {
      const whole = new Uint8Array(file.bytes);
      return {
        body: (async function* () {
          yield whole;
        })(),
        contentType: file.mimeType,
        size,
      };
    }
    const start = range.start;
    const end = range.end === undefined ? size - 1 : Math.min(range.end, size - 1);
    const slice =
      start > end || start >= size
        ? new Uint8Array(0)
        : new Uint8Array(file.bytes.subarray(start, end + 1));
    return {
      body: (async function* () {
        yield slice;
      })(),
      contentType: file.mimeType,
      size: slice.byteLength,
      range: { start, end, total: size },
    };
  }

  async deletePluginFile(principal: PluginRuntimeStoragePrincipal, publicId: string): Promise<void> {
    const list = this.fileList(principal);
    const index = list.findIndex((f) => f.publicId === publicId && f.status === "active");
    if (index === -1) throw FILE_MISSING();
    list.splice(index, 1);
  }

  async getQuota(): Promise<{ maxBytes: number; maxRecords: number }> {
    return this.quota;
  }

  async createCollection(
    principal: PluginRuntimeStoragePrincipal,
    input: { name: string; indexed_fields: string[]; quota_records?: number; quota_bytes?: number },
  ): Promise<RuntimeCollection> {
    const list = this.colList(principal);
    if (list.some((c) => c.name === input.name)) {
      throw new AppError("plugin_collection_exists", 409, "plugin_collection_exists");
    }
    const row: FakeCollection = {
      publicId: `c_${pid()}`,
      name: input.name,
      indexedFields: input.indexed_fields,
      quotaRecords: input.quota_records ?? null,
      quotaBytes: input.quota_bytes ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
      records: new Map(),
    };
    list.push(row);
    return row;
  }

  async listCollections(principal: PluginRuntimeStoragePrincipal): Promise<RuntimeCollection[]> {
    return this.colList(principal);
  }

  async deleteCollection(principal: PluginRuntimeStoragePrincipal, publicId: string): Promise<void> {
    const list = this.colList(principal);
    const index = list.findIndex((c) => c.publicId === publicId);
    if (index === -1) throw COLLECTION_MISSING();
    list.splice(index, 1);
  }

  async putRecord(
    principal: PluginRuntimeStoragePrincipal,
    collectionPublicId: string,
    recordPublicId: string | undefined,
    data: unknown,
  ): Promise<RuntimeRecord> {
    const collection = this.findCollection(principal, collectionPublicId);
    const payload = data as Record<string, unknown>;
    if (recordPublicId !== undefined) {
      const existing = collection.records.get(recordPublicId);
      if (existing === undefined) throw RECORD_MISSING();
      const updated: RuntimeRecord = { ...existing, data: payload, updatedAt: new Date() };
      collection.records.set(recordPublicId, updated);
      return updated;
    }
    const row: RuntimeRecord = {
      publicId: `r_${pid()}`,
      data: payload,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    collection.records.set(row.publicId, row);
    return row;
  }

  async queryRecords(
    principal: PluginRuntimeStoragePrincipal,
    collectionPublicId: string,
    query: Parameters<PluginRuntimeStoragePort["queryRecords"]>[2],
  ): Promise<{ items: RuntimeRecord[]; limit: number; offset: number; nextOffset: number | null }> {
    const collection = this.findCollection(principal, collectionPublicId);
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;
    const conditions = query.where ?? [];
    const filtered = [...collection.records.values()].filter((record) =>
      conditions.every((condition) =>
        matches(record.data[condition.field], condition.op, condition.value),
      ),
    );
    const items = filtered.slice(offset, offset + limit);
    return {
      items,
      limit,
      offset,
      nextOffset: filtered.length > offset + items.length ? offset + items.length : null,
    };
  }

  async deleteRecord(
    principal: PluginRuntimeStoragePrincipal,
    collectionPublicId: string,
    recordPublicId: string,
  ): Promise<void> {
    const collection = this.findCollection(principal, collectionPublicId);
    if (!collection.records.delete(recordPublicId)) throw RECORD_MISSING();
  }
}

function matches(actual: unknown, op: "eq" | "gte" | "lte", expected: unknown): boolean {
  if (op === "eq") return JSON.stringify(actual) === JSON.stringify(expected);
  const numeric = typeof actual === "number" && typeof expected === "number";
  const left = numeric ? (actual as number) : String(actual);
  const right = numeric ? (expected as number) : String(expected);
  return op === "gte" ? left >= right : left <= right;
}

const principalFor = (
  tokenId: string,
  overrides: Partial<PluginRuntimePrincipal> = {},
): PluginRuntimePrincipal => ({
  tokenId,
  orgId: ORG,
  namespaceId: 11,
  pluginKey: "p1",
  scopes: ["storage:read", "storage:write"],
  expiresAt: new Date("2027-01-01T00:00:00Z"),
  ...overrides,
});

interface Harness {
  app: ReturnType<typeof createServer>;
  storage: FakeStorage;
  audits: PluginRuntimeDeniedAudit[];
  gateState: { enabled: boolean };
}

async function harness(): Promise<Harness> {
  const audits: PluginRuntimeDeniedAudit[] = [];
  const gateState = { enabled: true };
  const gate: NamespacePluginGate = {
    isEnabled: async () => gateState.enabled,
    isAnyEnabled: async () => gateState.enabled,
    requireEnabled: async () => undefined,
  };
  const principals: Record<string, PluginRuntimePrincipal> = {
    "tok-rw": principalFor("tok-rw"),
    "tok-ro": principalFor("tok-ro", { scopes: ["storage:read"] }),
    "tok-wo": principalFor("tok-wo", { scopes: ["storage:write"] }),
    "tok-other": principalFor("tok-other", { pluginKey: "p2" }),
    "tok-ns2": principalFor("tok-ns2", { namespaceId: 12 }),
  };
  const storage = new FakeStorage();
  const runtimeAuth = new PluginRuntimeAuthenticatorService({
    tokenService: { authenticate: async (token: string) => principals[token] },
    gate,
    spaces: {
      resolve: async (orgId: number, ids: string[]) => {
        if (orgId !== ORG) return [];
        if (ids[0] === "sp1") return [11];
        if (ids[0] === "sp2") return [12];
        return [];
      },
    },
    auditDenied: async (entry) => {
      audits.push(entry);
    },
  });
  const app = createServer({
    service: "plugin-runtime-routes-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  const querySources = {
    putQuerySource: async () => {
      throw new Error("unreachable");
    },
    deleteQuerySource: async () => {
      throw new Error("unreachable");
    },
    listQuerySources: async () => [],
  };
  await app.register(async (scope) => {
    scope.register(multipart, { limits: { fileSize: 1024 * 1024, files: 1, fields: 20 } });
    registerPluginRuntimeRoutes(scope as unknown as AppServer, {
      runtimeAuth,
      storagePlugin: storage,
      querySources,
    });
  });
  await app.ready();
  return { app, storage, audits, gateState };
}

function multipartPayload(
  parts: Array<{ name: string; filename?: string; contentType?: string; body: string }>,
): { body: Buffer; contentType: string } {
  const boundary = `corekg${pid()}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    let head = `--${boundary}\r\ncontent-disposition: form-data; name="${part.name}"`;
    if (part.filename !== undefined) head += `; filename="${part.filename}"`;
    chunks.push(Buffer.from(`${head}\r\n`, "utf8"));
    if (part.contentType !== undefined) chunks.push(Buffer.from(`content-type: ${part.contentType}\r\n`, "utf8"));
    chunks.push(Buffer.from("\r\n", "utf8"), Buffer.from(part.body, "utf8"), Buffer.from("\r\n", "utf8"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function upload(
  h: Harness,
  token: string,
  body: string,
  query = "",
  filename = "note.txt",
) {
  const payload = multipartPayload([{ name: "file", filename, contentType: "text/plain", body }]);
  return h.app.inject({
    method: "POST",
    url: `${base("sp1")}/files${query}`,
    headers: { authorization: `Bearer ${token}`, "content-type": payload.contentType },
    payload: payload.body,
  });
}

describe("plugin runtime auth denials", () => {
  it("401 without header, 401 bad token, 403 scope/gate/namespace, audits never leak tokens", async () => {
    const h = await harness();
    const missing = await h.app.inject({ method: "GET", url: `${base("sp1")}/files` });
    expect(missing.statusCode).toBe(401);
    expect(missing.json()["code"]).toBe("unauthenticated");

    const bad = await h.app.inject({
      method: "GET",
      url: `${base("sp1")}/files`,
      headers: { authorization: "Bearer nope" },
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json()["code"]).toBe("invalid_plugin_token");

    const wrongScope = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/collections`,
      headers: { authorization: "Bearer tok-ro" },
      payload: { name: "notes", indexed_fields: ["sku"] },
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json()["code"]).toBe("plugin_scope_denied");

    h.gateState.enabled = false;
    const disabled = await h.app.inject({
      method: "GET",
      url: `${base("sp1")}/files`,
      headers: { authorization: "Bearer tok-rw" },
    });
    expect(disabled.statusCode).toBe(403);
    expect(disabled.json()["code"]).toBe("plugin_disabled");
    h.gateState.enabled = true;

    const mismatch = await h.app.inject({
      method: "GET",
      url: `${base("sp1")}/files`,
      headers: { authorization: "Bearer tok-ns2" },
    });
    expect(mismatch.statusCode).toBe(403);
    expect(mismatch.json()["code"]).toBe("namespace_mismatch");

    const reasons = h.audits.map((entry) => entry.reason);
    expect(reasons).toEqual([
      "unauthenticated",
      "invalid_plugin_token",
      "plugin_scope_denied",
      "plugin_disabled",
      "namespace_mismatch",
    ]);
    expect(h.audits[2]).toMatchObject({ scope: "storage:write" });
    expect(JSON.stringify(h.audits)).not.toContain("Bearer");
    expect(JSON.stringify(h.audits)).not.toContain("nope");
    await h.app.close();
  });

  it("unauthenticated/invalid-token denials carry namespacePublicId from the route", async () => {
    const h = await harness();
    await h.app.inject({ method: "GET", url: `${base("sp1")}/files` });
    await h.app.inject({
      method: "GET",
      url: `${base("sp1")}/collections`,
      headers: { authorization: "Bearer nope" },
    });
    expect(h.audits[0]).toMatchObject({ orgId: 0, reason: "unauthenticated", namespacePublicId: "sp1" });
    expect(h.audits[1]).toMatchObject({ reason: "invalid_plugin_token", namespacePublicId: "sp1" });
    await h.app.close();
  });
});

describe("plugin runtime files", () => {
  it("uploads via multipart and returns only public fields", async () => {
    const h = await harness();
    const res = await upload(h, "tok-rw", "hello world");
    expect(res.statusCode, res.body).toBe(201);
    const parsed = pluginFileResponseSchema.safeParse(res.json());
    expect(parsed.success).toBe(true);
    expect(res.json()).toMatchObject({
      filename: "note.txt",
      mime_type: "text/plain",
      media_kind: "other",
      size_bytes: 11,
      sensitivity: "internal",
      status: "active",
    });
    expect(res.body).not.toContain("storage_uri");
    expect(res.body).not.toContain("org");
    await h.app.close();
  });

  it("honours media_kind/sensitivity/purpose query defaults and validation", async () => {
    const h = await harness();
    const ok = await upload(h, "tok-rw", "x", "?media_kind=image&sensitivity=confidential&purpose=icon");
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ media_kind: "image", sensitivity: "confidential" });

    const badKind = await upload(h, "tok-rw", "x", "?media_kind=bogus");
    expect(badKind.statusCode).toBe(400);
    expect(badKind.json()["code"]).toBe("invalid_argument");
    const badSens = await upload(h, "tok-rw", "x", "?sensitivity=bogus");
    expect(badSens.statusCode).toBe(400);
    const badPurpose = await upload(h, "tok-rw", "x", `?purpose=${"p".repeat(65)}`);
    expect(badPurpose.statusCode).toBe(400);
    await h.app.close();
  });

  it("rejects empty or multi-file bodies and read-only uploaders", async () => {
    const h = await harness();
    const noFile = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/files`,
      headers: { authorization: "Bearer tok-rw", "content-type": "multipart/form-data; boundary=zx" },
      payload: Buffer.from("--zx\r\ncontent-disposition: form-data; name=\"a\"\r\n\r\nb\r\n--zx--\r\n"),
    });
    expect(noFile.statusCode).toBe(400);

    const two = multipartPayload([
      { name: "file", filename: "a.txt", contentType: "text/plain", body: "1" },
      { name: "file", filename: "b.txt", contentType: "text/plain", body: "2" },
    ]);
    const multi = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/files`,
      headers: { authorization: "Bearer tok-rw", "content-type": two.contentType },
      payload: two.body,
    });
    expect(multi.statusCode).toBe(400);

    const ro = await upload(h, "tok-ro", "x");
    expect(ro.statusCode).toBe(403);
    expect(ro.json()["code"]).toBe("plugin_scope_denied");
    await h.app.close();
  });

  it("lists files paginated and owner-scoped", async () => {
    const h = await harness();
    for (const body of ["one", "two", "three"]) {
      expect((await upload(h, "tok-rw", body)).statusCode).toBe(201);
    }
    const list = await h.app.inject({
      method: "GET",
      url: `${base("sp1")}/files?limit=2`,
      headers: { authorization: "Bearer tok-rw" },
    });
    expect(list.statusCode).toBe(200);
    expect(pluginFileListResponseSchema.safeParse(list.json()).success).toBe(true);
    expect(list.json()).toMatchObject({ limit: 2, offset: 0 });
    expect((list.json() as { items: unknown[] }).items).toHaveLength(2);

    const page2 = await h.app.inject({
      method: "GET",
      url: `${base("sp1")}/files?limit=2&offset=2`,
      headers: { authorization: "Bearer tok-rw" },
    });
    expect((page2.json() as { items: unknown[] }).items).toHaveLength(1);

    const other = await h.app.inject({
      method: "GET",
      url: `${base("sp1")}/files`,
      headers: { authorization: "Bearer tok-other" },
    });
    expect(other.statusCode).toBe(200);
    expect((other.json() as { items: unknown[] }).items).toEqual([]);

    for (const bad of ["limit=0", "limit=201", "limit=x", "offset=-1"]) {
      const res = await h.app.inject({
        method: "GET",
        url: `${base("sp1")}/files?${bad}`,
        headers: { authorization: "Bearer tok-rw" },
      });
      expect(res.statusCode).toBe(400);
    }
    await h.app.close();
  });

  it("downloads full and ranged bodies with storage-compatible headers", async () => {
    const h = await harness();
    const created = await upload(h, "tok-rw", "hello world");
    const id = (created.json() as { id: string }).id;
    const url = `${base("sp1")}/files/${id}/download`;

    const full = await h.app.inject({ method: "GET", url, headers: { authorization: "Bearer tok-ro" } });
    expect(full.statusCode, full.body).toBe(200);
    expect(full.rawPayload.toString()).toBe("hello world");
    expect(full.headers["content-length"]).toBe("11");
    expect(full.headers["accept-ranges"]).toBe("bytes");
    expect(full.headers["content-disposition"]).toContain('attachment; filename="note.txt"');
    expect(full.headers["content-range"]).toBeUndefined();

    const mid = await h.app.inject({
      method: "GET",
      url,
      headers: { authorization: "Bearer tok-ro", range: "bytes=0-2" },
    });
    expect(mid.statusCode).toBe(206);
    expect(mid.rawPayload.toString()).toBe("hel");
    expect(mid.headers["content-range"]).toBe("bytes 0-2/11");
    expect(mid.headers["content-length"]).toBe("3");

    const suffix = await h.app.inject({
      method: "GET",
      url,
      headers: { authorization: "Bearer tok-ro", range: "bytes=-3" },
    });
    expect(suffix.statusCode).toBe(206);
    expect(suffix.rawPayload.toString()).toBe("rld");
    expect(suffix.headers["content-range"]).toBe("bytes 8-10/11");

    const open = await h.app.inject({
      method: "GET",
      url,
      headers: { authorization: "Bearer tok-ro", range: "bytes=5-" },
    });
    expect(open.statusCode).toBe(206);
    expect(open.rawPayload.toString()).toBe(" world");

    const bogus = await h.app.inject({
      method: "GET",
      url,
      headers: { authorization: "Bearer tok-ro", range: "bytes=x-y" },
    });
    expect(bogus.statusCode).toBe(400);
    expect(bogus.json()["code"]).toBe("invalid_argument");

    const unsat = await h.app.inject({
      method: "GET",
      url,
      headers: { authorization: "Bearer tok-ro", range: "bytes=99-" },
    });
    expect(unsat.statusCode).toBe(416);
    expect(unsat.headers["content-range"]).toBe("bytes */11");
    expect(unsat.json()["code"]).toBe("range_not_satisfiable");

    const writeOnly = await h.app.inject({ method: "GET", url, headers: { authorization: "Bearer tok-wo" } });
    expect(writeOnly.statusCode).toBe(403);
    await h.app.close();
  });

  it("deletes files for the owner only and answers 404 after", async () => {
    const h = await harness();
    const created = await upload(h, "tok-rw", "data");
    const id = (created.json() as { id: string }).id;

    const cross = await h.app.inject({
      method: "DELETE",
      url: `${base("sp1")}/files/${id}`,
      headers: { authorization: "Bearer tok-other" },
    });
    expect(cross.statusCode).toBe(404);
    expect(cross.json()["code"]).toBe("storage_file_not_found");

    const removed = await h.app.inject({
      method: "DELETE",
      url: `${base("sp1")}/files/${id}`,
      headers: { authorization: "Bearer tok-rw" },
    });
    expect(removed.statusCode).toBe(200);
    expect(pluginDeletedResponseSchema.safeParse(removed.json()).success).toBe(true);
    expect(removed.json()).toEqual({ id, deleted: true });

    const gone = await h.app.inject({
      method: "GET",
      url: `${base("sp1")}/files/${id}/download`,
      headers: { authorization: "Bearer tok-rw" },
    });
    expect(gone.statusCode).toBe(404);
    expect(gone.json()["code"]).toBe("storage_file_not_found");
    await h.app.close();
  });
});

describe("plugin runtime collections and records", () => {
  const createCollection = (h: Harness, token: string, body: unknown, ns = "sp1") =>
    h.app.inject({
      method: "POST",
      url: `${base(ns)}/collections`,
      headers: { authorization: `Bearer ${token}` },
      payload: body as object,
    });

  it("creates collections with effective quotas and public-only fields", async () => {
    const h = await harness();
    const res = await createCollection(h, "tok-rw", {
      name: "notes",
      indexed_fields: ["sku", "n"],
      quota_records: 5,
    });
    expect(res.statusCode).toBe(201);
    expect(pluginCollectionResponseSchema.safeParse(res.json()).success).toBe(true);
    expect(res.json()).toMatchObject({
      name: "notes",
      indexed_fields: ["sku", "n"],
      quota_records: 5,
      quota_bytes: 100 * 1024 * 1024,
    });
    expect(res.body).not.toContain("plugin_key");
    expect(res.body).not.toContain("p1");

    const duplicate = await createCollection(h, "tok-rw", { name: "notes", indexed_fields: [] });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()["code"]).toBe("plugin_collection_exists");

    const invalid = await createCollection(h, "tok-rw", {
      name: "notes",
      indexed_fields: ["sku"],
      plugin_key: "evil",
    });
    expect(invalid.statusCode).toBe(400);
    const badFields = await createCollection(h, "tok-rw", { name: "ok", indexed_fields: ["1bad"] });
    expect(badFields.statusCode).toBe(400);
    await h.app.close();
  });

  it("lists collections per plugin scope", async () => {
    const h = await harness();
    await createCollection(h, "tok-rw", { name: "a", indexed_fields: ["k"] });
    await createCollection(h, "tok-other", { name: "b", indexed_fields: ["k"] });
    const mine = await h.app.inject({
      method: "GET",
      url: `${base("sp1")}/collections`,
      headers: { authorization: "Bearer tok-rw" },
    });
    expect(mine.statusCode).toBe(200);
    expect(pluginCollectionListResponseSchema.safeParse(mine.json()).success).toBe(true);
    expect((mine.json() as { items: unknown[] }).items).toHaveLength(1);
    expect(((mine.json() as { items: Array<{ name: string }> }).items[0] ?? {}).name).toBe("a");

    const readOnlyToken = await h.app.inject({
      method: "GET",
      url: `${base("sp1")}/collections`,
      headers: { authorization: "Bearer tok-ro" },
    });
    expect(readOnlyToken.statusCode).toBe(200);

    const crossNs = await h.app.inject({
      method: "GET",
      url: `${base("sp2")}/collections`,
      headers: { authorization: "Bearer tok-rw" },
    });
    expect(crossNs.statusCode).toBe(403);
    await h.app.close();
  });

  it("creates, updates, queries and deletes records with pagination and filters", async () => {
    const h = await harness();
    const col = await createCollection(h, "tok-rw", { name: "items", indexed_fields: ["sku", "n"] });
    const colId = (col.json() as { id: string }).id;

    const invalidBody = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/collections/${colId}/records`,
      headers: { authorization: "Bearer tok-rw" },
      payload: { data: [1, 2] },
    });
    expect(invalidBody.statusCode).toBe(400);

    const first = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/collections/${colId}/records`,
      headers: { authorization: "Bearer tok-rw" },
      payload: { data: { sku: "A", n: 1 } },
    });
    expect(first.statusCode).toBe(201);
    expect(pluginRecordResponseSchema.safeParse(first.json()).success).toBe(true);
    expect(first.json()).toMatchObject({ collection_id: colId, data: { sku: "A", n: 1 } });
    const recordId = (first.json() as { id: string }).id;

    const updated = await h.app.inject({
      method: "PUT",
      url: `${base("sp1")}/collections/${colId}/records/${recordId}`,
      headers: { authorization: "Bearer tok-rw" },
      payload: { data: { sku: "A", n: 2 } },
    });
    expect(updated.statusCode).toBe(200);
    expect((updated.json() as { data: { n: number } }).data.n).toBe(2);

    for (const n of [3, 4]) {
      await h.app.inject({
        method: "POST",
        url: `${base("sp1")}/collections/${colId}/records`,
        headers: { authorization: "Bearer tok-rw" },
        payload: { data: { sku: `B${n}`, n } },
      });
    }

    const query = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/collections/${colId}/records/query`,
      headers: { authorization: "Bearer tok-ro" },
      payload: {},
    });
    expect(query.statusCode).toBe(200);
    expect(pluginRecordQueryResponseSchema.safeParse(query.json()).success).toBe(true);
    expect(query.json()).toMatchObject({ limit: 50, offset: 0, next_offset: null });
    expect((query.json() as { items: unknown[] }).items).toHaveLength(3);

    const filtered = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/collections/${colId}/records/query`,
      headers: { authorization: "Bearer tok-rw" },
      payload: { where: [{ field: "n", op: "gte", value: 3 }], limit: 1 },
    });
    expect(filtered.statusCode).toBe(200);
    expect(filtered.json()).toMatchObject({ limit: 1, offset: 0, next_offset: 1 });
    const page2 = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/collections/${colId}/records/query`,
      headers: { authorization: "Bearer tok-rw" },
      payload: { where: [{ field: "n", op: "gte", value: 3 }], limit: 1, offset: 1 },
    });
    expect(page2.json()).toMatchObject({ offset: 1, next_offset: null });

    const writeOnly = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/collections/${colId}/records/query`,
      headers: { authorization: "Bearer tok-wo" },
      payload: {},
    });
    expect(writeOnly.statusCode).toBe(403);
    expect(writeOnly.json()["code"]).toBe("plugin_scope_denied");

    const badWhere = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/collections/${colId}/records/query`,
      headers: { authorization: "Bearer tok-rw" },
      payload: { where: [{ field: "n", op: "contains", value: 3 }] },
    });
    expect(badWhere.statusCode).toBe(400);

    const removed = await h.app.inject({
      method: "DELETE",
      url: `${base("sp1")}/collections/${colId}/records/${recordId}`,
      headers: { authorization: "Bearer tok-rw" },
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ id: recordId, deleted: true });
    const gone = await h.app.inject({
      method: "PUT",
      url: `${base("sp1")}/collections/${colId}/records/${recordId}`,
      headers: { authorization: "Bearer tok-rw" },
      payload: { data: { sku: "A", n: 9 } },
    });
    expect(gone.statusCode).toBe(404);
    expect(gone.json()["code"]).toBe("plugin_record_not_found");
    await h.app.close();
  });

  it("isolates records per plugin and answers 404 for foreign collections", async () => {
    const h = await harness();
    const col = await createCollection(h, "tok-rw", { name: "items", indexed_fields: ["sku"] });
    const colId = (col.json() as { id: string }).id;

    const otherQuery = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/collections/${colId}/records/query`,
      headers: { authorization: "Bearer tok-other" },
      payload: {},
    });
    expect(otherQuery.statusCode).toBe(404);
    expect(otherQuery.json()["code"]).toBe("plugin_collection_not_found");

    const otherDelete = await h.app.inject({
      method: "DELETE",
      url: `${base("sp1")}/collections/${colId}`,
      headers: { authorization: "Bearer tok-other" },
      payload: {},
    });
    expect(otherDelete.statusCode).toBe(404);

    const removed = await h.app.inject({
      method: "DELETE",
      url: `${base("sp1")}/collections/${colId}`,
      headers: { authorization: "Bearer tok-rw" },
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ id: colId, deleted: true });

    const afterDelete = await h.app.inject({
      method: "POST",
      url: `${base("sp1")}/collections/${colId}/records`,
      headers: { authorization: "Bearer tok-rw" },
      payload: { data: { sku: "X" } },
    });
    expect(afterDelete.statusCode).toBe(404);
    await h.app.close();
  });
});

describe("createPluginModule runtime wiring", () => {
  it("builds runtimeAuth, resolves storagePlugin and mounts runtime routes", async () => {
    const executor = {
      getExecutor() {
        return this;
      },
      withPlugins() {
        return this;
      },
      transformQuery(node: unknown) {
        return node;
      },
      compileQuery: () => ({ sql: "", parameters: [] as unknown[] }),
      executeQuery: async () => ({ rows: [], numAffectedRows: 0n }),
    };
    const db = {
      ...executor,
      transaction: () => ({
        execute: async (fn: (trx: unknown) => unknown) => fn(executor),
      }),
    } as unknown as Db;
    const app = createServer({
      service: "plugin-runtime-module-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    let resolved = 0;
    const holder: { services?: PluginModuleServices } = {};
    createPluginModule({
      catalog: createPluginCatalog([]),
      authenticator: {
        authenticate: async () => {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        },
        principalOf: () => ({ kind: "user", userId: 1, orgId: 1 }),
      },
      spaces: { resolve: async () => [] },
      authorizer: { require: async () => undefined },
      storagePlugin: () => {
        resolved += 1;
        return new FakeStorage();
      },
      onServices: (services) => {
        holder.services = services;
      },
    }).register?.(app, {
      config: { service: "plugin-runtime-module-test" },
      logger: app.log,
      db,
    } as unknown as ModuleContext);
    await app.ready();

    expect(resolved).toBe(1);
    expect(holder.services?.runtimeAuth).toBeInstanceOf(PluginRuntimeAuthenticatorService);
    const anonymous = await app.inject({ method: "GET", url: `${base("sp1")}/files` });
    expect(anonymous.statusCode, anonymous.body).toBe(401);
    expect(anonymous.json()["code"]).toBe("unauthenticated");
    // Multipart is registered on the module's own scope: without it Fastify
    // would reject the content-type with 415 before the auth preHandler.
    const uploadNoAuth = await app.inject({
      method: "POST",
      url: `${base("sp1")}/files`,
      headers: { "content-type": "multipart/form-data; boundary=none" },
      payload: Buffer.alloc(0),
    });
    expect(uploadNoAuth.statusCode).toBe(401);
    await app.close();
  });
});

const url = process.env.TEST_DATABASE_URL;
const schema = `plugin_runtime_${pid()}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("createPluginRuntimeDeniedAudit (PostgreSQL)", () => {
  let db: Db;
  let orgId = 0;
  let nsId = 0;
  let nsPublic = "";
  const warnings: unknown[] = [];
  const logger = {
    warn: (payload?: unknown) => {
      warnings.push(payload);
    },
  } as unknown as Logger;

  const deniedRows = async (): Promise<Array<{ after: Record<string, unknown>; org_id: string; namespace_id: string | null }>> => {
    const rows = await sql<{ after: Record<string, unknown>; org_id: string; namespace_id: string | null }>`
      select "after", org_id, namespace_id from audit_logs
      where action = 'plugin.runtime.denied' order by id
    `.execute(db);
    return rows.rows;
  };

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]?.id);
    nsPublic = pid();
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${nsPublic}, ${orgId}, 'One') returning id
    `.execute(db);
    nsId = Number(ns.rows[0]?.id);
  });

  afterAll(async () => {
    if (db !== undefined) await destroyDb(db);
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("writes a row with auth_ref/scope metadata for known orgs and never raw tokens", async () => {
    const writer = createPluginRuntimeDeniedAudit(db, logger);
    await writer({
      orgId,
      namespaceId: nsId,
      tokenId: "tok-777",
      pluginKey: "p1",
      reason: "plugin_scope_denied",
      scope: "storage:write" as PluginRuntimeScope,
    });
    const rows = await deniedRows();
    const last = rows[rows.length - 1];
    expect(last?.after).toMatchObject({
      reason: "plugin_scope_denied",
      auth_ref: "tok-777",
      plugin_key: "p1",
      scope: "storage:write",
    });
    expect(last?.after).not.toHaveProperty("token_id");
    expect(JSON.stringify(last?.after)).not.toContain("ckp_");
  });

  it("resolves the org through namespacePublicId when orgId is unknown", async () => {
    const writer = createPluginRuntimeDeniedAudit(db, logger);
    await writer({ orgId: 0, namespaceId: null, namespacePublicId: nsPublic, reason: "invalid_plugin_token" });
    const rows = await deniedRows();
    const last = rows[rows.length - 1];
    expect(Number(last?.org_id)).toBe(orgId);
    expect(Number(last?.namespace_id)).toBe(nsId);
    expect(last?.after).toMatchObject({ reason: "invalid_plugin_token", namespace_public_id: nsPublic });
  });

  it("falls back to the logger when org and namespace are unknown", async () => {
    const writer = createPluginRuntimeDeniedAudit(db, logger);
    const before = (await deniedRows()).length;
    await expect(
      writer({ orgId: 0, namespaceId: null, namespacePublicId: "ghost-ns", reason: "unauthenticated" }),
    ).resolves.toBeUndefined();
    expect((await deniedRows()).length).toBe(before);
    expect(warnings.at(-1)).toMatchObject({ action: "plugin.runtime.denied", reason: "unauthenticated" });
  });
});
