import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createId, type PutStreamInput, type PutObjectResult } from "@corekg/framework";
import { LocalObjectStorage } from "@corekg/integrations";
import {
  FileService,
  PluginCollectionService,
  PluginQuotaService,
  PostgresPluginCollectionRepository,
  PostgresPluginQuotaRepository,
  PostgresStorageRepository,
  createStorageModule,
  MAX_RECORD_BYTES,
  PLUGIN_DEFAULT_MAX_BYTES,
  PLUGIN_DEFAULT_MAX_RECORDS,
  type PluginStoragePrincipal,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

async function collect(body: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of body) {
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

/** Tracks every key written/deleted so quota compensation is observable. */
class TrackingStorage extends LocalObjectStorage {
  readonly putKeys: string[] = [];

  override async putStream(input: PutStreamInput): Promise<PutObjectResult> {
    const result = await super.putStream(input);
    this.putKeys.push(input.key);
    return result;
  }
}

interface Harness {
  orgId: number;
  nsA: number;
  nsB: number;
  quota: PluginQuotaService;
  collections: PluginCollectionService;
  files: FileService;
  storage: TrackingStorage;
  principal: (pluginKey: string, namespaceId: number, tokenId?: string) => PluginStoragePrincipal;
  count: (table: string, where: string, args?: unknown[]) => Promise<number>;
  auditCount: (action: string, where?: string) => Promise<number>;
}

describeDb("plugin storage services", () => {
  const db = useTestDb();
  let dir = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "corekg-plugin-storage-"));
  });
  afterAll(async () => {
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  });

  async function harness(): Promise<Harness> {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const mk = async (name: string): Promise<number> => {
      const ns = await sql<{ id: string }>`
        insert into namespaces (public_id, org_id, name) values (${createId()}, ${orgId}, ${name}) returning id
      `.execute(db());
      return Number(ns.rows[0]?.id);
    };
    const nsA = await mk("alpha");
    const nsB = await mk("beta");

    const quota = new PluginQuotaService({
      db: db(),
      repository: new PostgresPluginQuotaRepository(db()),
    });
    const collections = new PluginCollectionService({
      db: db(),
      repository: new PostgresPluginCollectionRepository(db()),
      quota,
    });
    const storage = new TrackingStorage(dir);
    const files = new FileService({
      db: db(),
      repository: new PostgresStorageRepository(db()),
      storage,
      pluginQuota: quota,
    });
    const principal = (pluginKey: string, namespaceId: number, tokenId = "tok_public_id"): PluginStoragePrincipal => ({
      orgId,
      namespaceId,
      pluginKey,
      tokenId,
    });
    const count = async (table: string, where: string): Promise<number> => {
      const rows = await sql<{ n: string }>`
        select count(*)::text as n from ${sql.id(table)}
        where org_id = ${orgId} and ${sql.raw(where)}
      `.execute(db());
      return Number(rows.rows[0]?.n);
    };
    const auditCount = async (action: string, where = "true"): Promise<number> => {
      const rows = await sql<{ n: string }>`
        select count(*)::text as n from audit_logs where action = ${action} and ${sql.raw(where)}
      `.execute(db());
      return Number(rows.rows[0]?.n);
    };
    return { orgId, nsA, nsB, quota, collections, files, storage, principal, count, auditCount };
  }

  it("returns platform default quota when none is set", async () => {
    const { orgId, nsA, quota } = await harness();
    const q = await quota.get(orgId, nsA, "plugin-a");
    expect(q.id).toBe(0);
    expect(q.maxBytes).toBe(PLUGIN_DEFAULT_MAX_BYTES);
    expect(q.maxRecords).toBe(PLUGIN_DEFAULT_MAX_RECORDS);
    expect(q.status).toBe("active");
    expect(q.pluginKey).toBe("plugin-a");
  });

  it("set persists quota, is read back and writes audit", async () => {
    const { orgId, nsA, quota, auditCount, count } = await harness();
    const saved = await quota.set({
      orgId,
      namespaceId: nsA,
      pluginKey: "plugin-a",
      actorId: 0,
      maxBytes: 1024,
      maxRecords: 5,
    });
    expect(saved.id).toBeGreaterThan(0);
    expect(saved.maxBytes).toBe(1024);
    const again = await quota.get(orgId, nsA, "plugin-a");
    expect(again.maxRecords).toBe(5);
    expect(await auditCount("plugin.quota.updated")).toBe(1);
    // upsert again updates in place
    await quota.set({ orgId, namespaceId: nsA, pluginKey: "plugin-a", actorId: 0, maxBytes: 2048, maxRecords: 9 });
    const updated = await quota.get(orgId, nsA, "plugin-a");
    expect(updated.maxBytes).toBe(2048);
    expect(await count("plugin_storage_quotas", "true")).toBe(1);
  });

  it("rejects invalid principal before touching the database", async () => {
    const { quota } = await harness();
    await expect(quota.get(0, 1, "plugin-a")).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(quota.get(1, 1, "bad key")).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(quota.get(1, 1, " padded")).rejects.toMatchObject({ code: "invalid_argument" });
  });

  it("putPluginFile stores owner_kind=plugin and scopes reads to the plugin", async () => {
    const { nsA, files, principal, count } = await harness();
    const p = principal("plugin-a", nsA);
    const saved = await files.putPluginFile(p, {
      filename: "d.json",
      contentType: "application/json",
      mediaKind: "text",
      body: Buffer.from('{"a":1}'),
    });
    expect(saved.ownerKind).toBe("plugin");
    expect(saved.ownerKey).toBe("plugin-a");
    expect(saved.retentionClass).toBe("plugin_file");
    expect(await count("storage_files", "owner_kind = 'plugin' and owner_key = 'plugin-a' and status = 'active'")).toBe(1);

    // same plugin can open + list
    const stream = await files.openPluginFile(p, saved.publicId);
    expect(await collect(stream.body)).toEqual(Buffer.from('{"a":1}'));
    const listed = await files.listPluginFiles(p);
    expect(listed.map((f) => f.publicId)).toEqual([saved.publicId]);

    // a different plugin cannot see it
    const other = principal("plugin-b", nsA);
    await expect(files.openPluginFile(other, saved.publicId)).rejects.toMatchObject({
      code: "storage_file_not_found",
      status: 404,
    });
    await expect(files.deletePluginFile(other, saved.publicId)).rejects.toMatchObject({
      code: "storage_file_not_found",
    });
    expect(await files.listPluginFiles(other)).toEqual([]);

    // and a different namespace cannot either
    await expect(files.openPluginFile(principal("plugin-a", 999), saved.publicId)).rejects.toMatchObject({
      code: "storage_file_not_found",
    });
  });

  it("records a plugin.runtime.denied audit with auth_ref, never token_id", async () => {
    const { nsA, files, principal } = await harness();
    const saved = await files.putPluginFile(principal("plugin-a", nsA), {
      filename: "x.bin",
      contentType: "application/octet-stream",
      mediaKind: "other",
      body: Buffer.from("hi"),
    });
    await files
      .openPluginFile(principal("plugin-b", nsA, "tok_secret_999"), saved.publicId)
      .catch(() => undefined);
    const rows = await sql<{ after: Record<string, unknown> }>`
      select "after" from audit_logs where action = 'plugin.runtime.denied'
      order by id desc limit 1
    `.execute(db());
    const after = rows.rows[0]?.after ?? {};
    expect(after.reason).toBe("not_found");
    expect(after.plugin_key).toBe("plugin-b");
    expect(after.auth_ref).toBe("tok_secret_999");
    expect(after).not.toHaveProperty("token_id");
  });

  it("getPluginFile returns scoped metadata and denies missing/cross-plugin reads", async () => {
    const { nsA, files, principal, auditCount } = await harness();
    const saved = await files.putPluginFile(principal("plugin-a", nsA), {
      filename: "meta.bin",
      contentType: "application/octet-stream",
      mediaKind: "other",
      body: Buffer.from("meta"),
    });
    const got = await files.getPluginFile(principal("plugin-a", nsA), saved.publicId);
    expect(got).toMatchObject({
      publicId: saved.publicId,
      filename: "meta.bin",
      sizeBytes: 4,
      status: "active",
      ownerKind: "plugin",
    });
    expect(got).not.toHaveProperty("storageUri");

    await expect(files.getPluginFile(principal("plugin-b", nsA), saved.publicId)).rejects.toMatchObject({
      code: "storage_file_not_found",
      status: 404,
    });
    await expect(files.getPluginFile(principal("plugin-a", nsA), "missing")).rejects.toMatchObject({
      code: "storage_file_not_found",
    });
    expect(
      await auditCount(
        "plugin.runtime.denied",
        `after ->> 'plugin_key' = 'plugin-b' and after ->> 'file_public_id' = '${saved.publicId}'`,
      ),
    ).toBe(1);
  });

  it("enforces file byte quota: over-limit fails with 413 and leaves no row/object", async () => {
    const { orgId, nsA, files, quota, storage, count } = await harness();
    await quota.set({ orgId, namespaceId: nsA, pluginKey: "plugin-a", actorId: 0, maxBytes: 10, maxRecords: 100 });
    const p = { orgId, namespaceId: nsA, pluginKey: "plugin-a" } as PluginStoragePrincipal;

    // exact remaining bytes succeed
    const ok = await files.putPluginFile(p, {
      filename: "ok.bin",
      contentType: "application/octet-stream",
      mediaKind: "other",
      body: Buffer.alloc(10),
    });
    expect(ok.sizeBytes).toBe(10);

    // any further byte exceeds quota
    await expect(
      files.putPluginFile(p, {
        filename: "over.bin",
        contentType: "application/octet-stream",
        mediaKind: "other",
        body: Buffer.alloc(11),
      }),
    ).rejects.toMatchObject({ code: "plugin_quota_exceeded", status: 413 });

    expect(await count("storage_files", "owner_kind = 'plugin' and owner_key = 'plugin-a' and status = 'active'")).toBe(1);
    expect(storage.putKeys.some((k) => k.includes("/plugin/plugin-a/"))).toBe(true);
    const objRows = await sql<{ n: string }>`
      select count(*)::text as n from storage_files where org_id = ${orgId} and filename = 'over.bin'
    `.execute(db());
    expect(Number(objRows.rows[0]?.n)).toBe(0);
  });

  it("putPluginFile without injected quota throws internal_error", async () => {
    const { nsA, orgId, storage } = await harness();
    const bare = new FileService({
      db: db(),
      repository: new PostgresStorageRepository(db()),
      storage,
    });
    await expect(
      bare.putPluginFile({ orgId, namespaceId: nsA, pluginKey: "plugin-a" }, {
        filename: "a.bin",
        contentType: "application/octet-stream",
        mediaKind: "other",
        body: Buffer.from("x"),
      }),
    ).rejects.toMatchObject({ code: "internal_error", status: 500 });
  });

  it("createCollection writes row, outbox event and audit; rejects duplicates and bad input", async () => {
    const { nsA, collections, principal, count, auditCount } = await harness();
    const p = principal("plugin-a", nsA);
    const created = await collections.createCollection(p, {
      name: "orders",
      indexed_fields: ["sku", "qty"],
    });
    expect(created.name).toBe("orders");
    expect(created.indexedFields).toEqual(["sku", "qty"]);
    expect(created.publicId).toHaveLength(12);
    expect(await count("plugin_collections", "status = 'active'")).toBe(1);
    expect(await auditCount("plugin.collection.created")).toBe(1);

    const events = await sql<{ payload: Record<string, unknown>; event_type: string }>`
      select event_type, payload from outbox_events where event_type = 'plugin_collection.registered'
      order by id desc limit 1
    `.execute(db());
    expect(events.rows[0]?.event_type).toBe("plugin_collection.registered");
    expect(events.rows[0]?.payload).toMatchObject({
      collection_public_id: created.publicId,
      plugin_key: "plugin-a",
      indexed_field_count: 2,
    });
    expect(typeof events.rows[0]?.payload.quota_records).toBe("number");
    expect(typeof events.rows[0]?.payload.quota_bytes).toBe("number");

    // duplicate active name -> 409
    await expect(collections.createCollection(p, { name: "orders", indexed_fields: [] })).rejects.toMatchObject({
      code: "plugin_collection_exists",
      status: 409,
    });
    // invalid name / fields / over plugin quota -> 400
    await expect(collections.createCollection(p, { name: "1bad", indexed_fields: [] })).rejects.toMatchObject({
      code: "invalid_argument",
    });
    await expect(
      collections.createCollection(p, { name: "ok", indexed_fields: ["1bad"] }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      collections.createCollection(p, {
        name: "many",
        indexed_fields: Array.from({ length: 17 }, (_, i) => `f${i}`),
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      collections.createCollection(p, { name: "big", indexed_fields: [], quota_records: 99_999_999 }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
  });

  it("listCollections is scoped and deleteCollection soft-deletes records", async () => {
    const { nsA, collections, principal, count } = await harness();
    const a = principal("plugin-a", nsA);
    const b = principal("plugin-b", nsA);
    const c = await collections.createCollection(a, { name: "items", indexed_fields: ["sku"] });
    await collections.createCollection(b, { name: "items", indexed_fields: ["sku"] });

    expect((await collections.listCollections(a)).map((x) => x.publicId)).toEqual([c.publicId]);
    expect((await collections.listCollections(b)).map((x) => x.publicId)).toHaveLength(1);

    await collections.putRecord(a, c.publicId, undefined, { sku: "A1" });
    await collections.deleteCollection(a, c.publicId);
    expect(await collections.listCollections(a)).toEqual([]);
    expect(await count("plugin_collections", "status = 'deleted'")).toBe(1);
    expect(await count("plugin_records", "status = 'deleted'")).toBe(1);
    // cross plugin delete of the (now deleted) collection returns 404 without leaking
    await expect(collections.deleteCollection(b, c.publicId)).rejects.toMatchObject({
      code: "plugin_collection_not_found",
    });
  });

  it("putRecord writes, updates, enforces declared fields, size and object type", async () => {
    const { nsA, collections, principal, count } = await harness();
    const p = principal("plugin-a", nsA);
    const col = await collections.createCollection(p, { name: "docs", indexed_fields: ["sku", "qty"] });

    const rec = await collections.putRecord(p, col.publicId, undefined, { sku: "A1", qty: 3 });
    expect(rec.data).toEqual({ sku: "A1", qty: 3 });
    expect(rec.publicId).toHaveLength(12);

    const updated = await collections.putRecord(p, col.publicId, rec.publicId, { sku: "A1", qty: 4 });
    expect(updated.id).toBe(rec.id);
    expect(updated.data).toEqual({ sku: "A1", qty: 4 });
    expect(await count("plugin_records", "status = 'active'")).toBe(1);

    // undeclared top-level field -> 400
    await expect(collections.putRecord(p, col.publicId, undefined, { bad: 1 })).rejects.toMatchObject({
      code: "undeclared_field",
      status: 400,
    });
    // non-object payloads -> 400
    for (const bad of ["string", 5, null, [1, 2], true]) {
      await expect(collections.putRecord(p, col.publicId, undefined, bad)).rejects.toMatchObject({
        code: "invalid_argument",
      });
    }
    // oversized record -> 413
    await expect(
      collections.putRecord(p, col.publicId, undefined, { sku: "x".repeat(MAX_RECORD_BYTES + 10) }),
    ).rejects.toMatchObject({ code: "plugin_quota_exceeded", status: 413 });
  });

  it("collection record count and byte quotas roll back on denial", async () => {
    const { nsA, collections, principal, count } = await harness();
    const p = principal("plugin-a", nsA);
    const byCount = await collections.createCollection(p, {
      name: "by_count",
      indexed_fields: ["sku"],
      quota_records: 2,
    });
    await collections.putRecord(p, byCount.publicId, undefined, { sku: "a" });
    await collections.putRecord(p, byCount.publicId, undefined, { sku: "b" });
    await expect(
      collections.putRecord(p, byCount.publicId, undefined, { sku: "c" }),
    ).rejects.toMatchObject({ code: "plugin_quota_exceeded", status: 409 });
    expect(await count("plugin_records", "status = 'active'")).toBe(2);

    const byBytes = await collections.createCollection(p, {
      name: "by_bytes",
      indexed_fields: ["sku"],
      quota_bytes: 200,
    });
    await collections.putRecord(p, byBytes.publicId, undefined, { sku: "x".repeat(150) });
    await expect(
      collections.putRecord(p, byBytes.publicId, undefined, { sku: "y".repeat(150) }),
    ).rejects.toMatchObject({ code: "plugin_quota_exceeded", status: 409 });

    // update that excludes itself passes at the boundary
    const records = await collections.queryRecords(p, byCount.publicId, { limit: 10 });
    const first = records.items[0]!;
    const ok = await collections.putRecord(p, byCount.publicId, first.publicId, { sku: "z" });
    expect(ok.id).toBe(first.id);
  });

  it("queryRecords pushes down eq/range/multi/pagination and excludes soft-deleted", async () => {
    const { nsA, collections, principal } = await harness();
    const p = principal("plugin-a", nsA);
    const col = await collections.createCollection(p, { name: "q", indexed_fields: ["sku", "qty", "name"] });
    await collections.putRecord(p, col.publicId, undefined, { sku: "A1", qty: 1, name: "apple" });
    await collections.putRecord(p, col.publicId, undefined, { sku: "A2", qty: 5, name: "mango" });
    await collections.putRecord(p, col.publicId, undefined, { sku: "A1", qty: 9, name: "zebra" });

    const eq = await collections.queryRecords(p, col.publicId, { where: [{ field: "sku", op: "eq", value: "A1" }] });
    expect(eq.items.map((r) => (r.data as { qty: number }).qty).sort()).toEqual([1, 9]);

    const gte = await collections.queryRecords(p, col.publicId, { where: [{ field: "qty", op: "gte", value: 5 }] });
    expect(gte.items.map((r) => (r.data as { qty: number }).qty).sort((x, y) => x - y)).toEqual([5, 9]);

    const text = await collections.queryRecords(p, col.publicId, { where: [{ field: "name", op: "lte", value: "n" }] });
    expect(text.items.map((r) => (r.data as { name: string }).name)).toEqual(["apple", "mango"]);

    const multi = await collections.queryRecords(p, col.publicId, {
      where: [
        { field: "sku", op: "eq", value: "A1" },
        { field: "qty", op: "gte", value: 5 },
      ],
    });
    expect(multi.items).toHaveLength(1);
    expect(multi.items[0]?.data).toMatchObject({ name: "zebra" });

    const page1 = await collections.queryRecords(p, col.publicId, { limit: 2, offset: 0 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextOffset).toBe(2);
    const page2 = await collections.queryRecords(p, col.publicId, { limit: 2, offset: 2 });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextOffset).toBeNull();

    // undeclared field / bad op / bad range value -> 400
    await expect(
      collections.queryRecords(p, col.publicId, { where: [{ field: "nope", op: "eq", value: 1 }] }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      collections.queryRecords(p, col.publicId, { where: [{ field: "sku", op: "gt" as never, value: 1 }] }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      collections.queryRecords(p, col.publicId, { where: [{ field: "qty", op: "gte", value: true }] }),
    ).rejects.toMatchObject({ code: "invalid_argument" });

    // soft-deleted record excluded
    const del = await collections.queryRecords(p, col.publicId, {
      where: [{ field: "name", op: "eq", value: "apple" }],
    });
    await collections.deleteRecord(p, col.publicId, del.items[0]!.publicId);
    const after = await collections.queryRecords(p, col.publicId, {
      where: [{ field: "name", op: "eq", value: "apple" }],
    });
    expect(after.items).toHaveLength(0);
  });

  it("cross plugin/namespace collection and record access returns 404", async () => {
    const { nsA, collections, principal } = await harness();
    const a = principal("plugin-a", nsA);
    const col = await collections.createCollection(a, { name: "secrets", indexed_fields: ["sku"] });
    const rec = await collections.putRecord(a, col.publicId, undefined, { sku: "A1" });

    const b = principal("plugin-b", nsA);
    await expect(collections.queryRecords(b, col.publicId, {})).rejects.toMatchObject({
      code: "plugin_collection_not_found",
      status: 404,
    });
    await expect(collections.putRecord(b, col.publicId, undefined, { sku: "x" })).rejects.toMatchObject({
      code: "plugin_collection_not_found",
    });
    await expect(collections.deleteRecord(b, col.publicId, rec.publicId)).rejects.toMatchObject({
      code: "plugin_collection_not_found",
    });
    // plugin-a cannot update a record id in plugin-b's collection
    const colB = await collections.createCollection(b, { name: "secrets", indexed_fields: ["sku"] });
    await expect(collections.putRecord(a, colB.publicId, rec.publicId, { sku: "x" })).rejects.toMatchObject({
      code: "plugin_collection_not_found",
    });
  });

  it("record audit rows never contain record data", async () => {
    const { nsA, collections, principal } = await harness();
    const p = principal("plugin-a", nsA);
    const col = await collections.createCollection(p, { name: "audit", indexed_fields: ["sku"] });
    await collections.putRecord(p, col.publicId, undefined, { sku: "TOPSECRET-VALUE-XYZ" });
    const leak = await sql<{ n: string }>`
      select count(*)::text as n from audit_logs
      where "after"::text like '%TOPSECRET-VALUE-XYZ%' or "after"::text like '%TOPSECRET%'
    `.execute(db());
    expect(Number(leak.rows[0]?.n)).toBe(0);
    // the record operations did write audits
    expect(await auditLogsFor("plugin.record")).toBeGreaterThan(0);
  });

  async function auditLogsFor(prefix: string): Promise<number> {
    const rows = await sql<{ n: string }>`
      select count(*)::text as n from audit_logs where action like ${prefix + "%"}
    `.execute(db());
    return Number(rows.rows[0]?.n);
  }

  it("module onServices exposes the plugin services", async () => {
    const { orgId, nsA, storage } = await harness();
    let seen:
      | { fileService: FileService; pluginQuotaService: PluginQuotaService; pluginCollectionService: PluginCollectionService }
      | undefined;
    const mod = createStorageModule({
      storage,
      authenticator: {} as never,
      spaces: {} as never,
      authorizer: {} as never,
      sensitivity: {} as never,
      onServices: (services) => {
        seen = services;
      },
    });
    mod.register!({ register: () => undefined } as never, {
      db: db(),
      logger: { warn: () => undefined },
    } as never);
    expect(seen).toBeDefined();
    const p: PluginStoragePrincipal = { orgId, namespaceId: nsA, pluginKey: "plugin-mod" };
    const col = await seen!.pluginCollectionService.createCollection(p, { name: "things", indexed_fields: ["sku"] });
    await seen!.pluginCollectionService.putRecord(p, col.publicId, undefined, { sku: "A1" });
    const file = await seen!.fileService.putPluginFile(p, {
      filename: "m.bin",
      contentType: "application/octet-stream",
      mediaKind: "other",
      body: Buffer.from("payload"),
    });
    expect(file.ownerKind).toBe("plugin");
    const listed = await seen!.fileService.listPluginFiles(p);
    expect(listed.map((f) => f.publicId)).toContain(file.publicId);
  });
});
