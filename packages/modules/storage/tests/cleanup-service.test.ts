import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId, type Job } from "@corekg/framework";
import { CatalogService, PostgresCatalogRepository } from "@corekg/catalog";
import { LocalObjectStorage } from "@corekg/integrations";
import {
  CleanupService,
  FileService,
  PostgresStorageRepository,
  STORAGE_CLEANUP_JOB_TYPE,
  STORAGE_CLEANUP_QUEUE,
  createStorageCleanupHandler,
  type CleanupInput,
  type CleanupResult,
  type PutFileInput,
  type StorageFile,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

/** Records every key passed to delete so purge paths are observable. */
class TrackingStorage extends LocalObjectStorage {
  readonly deletedKeys: string[] = [];
  failingKeys = new Set<string>();

  override async delete(key: string): Promise<void> {
    this.deletedKeys.push(key);
    if (this.failingKeys.has(key)) throw new Error("object store unreachable");
    await super.delete(key);
  }
}

describeDb("storage cleanup service", () => {
  const db = useTestDb();
  let dir = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "corekg-cleanup-test-"));
  });
  afterAll(async () => {
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  });

  async function setup(storage: TrackingStorage = new TrackingStorage(dir)) {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${createId()}, ${orgId}, 'alpha') returning id
    `.execute(db());
    const namespaceId = Number(ns.rows[0]?.id);
    const repository = new PostgresStorageRepository(db());
    const catalog = new CatalogService({
      db: db(),
      repository: new PostgresCatalogRepository(db()),
    });
    const files = new FileService({ db: db(), repository, storage, catalog });
    const cleanup = new CleanupService({ db: db(), repository, storage, catalog });
    const file = async (overrides: Partial<PutFileInput> = {}): Promise<StorageFile> =>
      files.putFile({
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
    const expire = async (publicId: string): Promise<void> => {
      await sql`
        update storage_files set expires_at = now() - interval '1 hour'
        where org_id = ${orgId} and public_id = ${publicId}
      `.execute(db());
    };
    const fileRow = async (publicId: string) => {
      const rows = await sql<{ status: string; storage_uri: string }>`
        select status, storage_uri from storage_files
        where org_id = ${orgId} and public_id = ${publicId}
      `.execute(db());
      return rows.rows[0]!;
    };
    return { orgId, namespaceId, storage, repository, catalog, files, cleanup, file, expire, fileRow };
  }

  it("soft_then_purge: expired file goes active -> expired -> deleted, objects removed, idempotent on re-run", async () => {
    const ctx = await setup();
    const saved = await ctx.file();
    const png = Buffer.from("thumb-bytes");
    const derivative = await ctx.files.registerDerivative({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      filePublicId: saved.publicId,
      derivativeKind: "thumbnail",
      body: png,
      mimeType: "image/png",
    });
    await ctx.expire(saved.publicId);

    const result = await ctx.cleanup.run({ orgId: ctx.orgId });
    expect(result).toEqual({ expiredFiles: 1, purgedObjects: 2, failed: 0 });

    const row = await ctx.fileRow(saved.publicId);
    expect(row.status).toBe("deleted");
    expect(row.storage_uri).toBe("");
    const derivativeRows = await sql<{ status: string; storage_uri: string }>`
      select status, storage_uri from media_derivatives where public_id = ${derivative.publicId}
    `.execute(db());
    expect(derivativeRows.rows[0]).toEqual({ status: "deleted", storage_uri: "" });

    const fileKey = `org/${ctx.orgId}/ns/${ctx.namespaceId}/files/platform/document/source/${saved.publicId}.bin`;
    expect(ctx.storage.deletedKeys).toContain(fileKey);
    await expect(ctx.storage.get(fileKey)).rejects.toThrow();

    // Re-run: no duplicate deletes, no state change.
    const deletedBefore = ctx.storage.deletedKeys.length;
    const again = await ctx.cleanup.run({ orgId: ctx.orgId });
    expect(again).toEqual({ expiredFiles: 0, purgedObjects: 0, failed: 0 });
    expect(ctx.storage.deletedKeys).toHaveLength(deletedBefore);

    // Audit + outbox exist and never leak the object locator.
    const audits = await sql<{ action: string; before: unknown; after: unknown }>`
      select action, "before", "after" from audit_logs
      where org_id = ${ctx.orgId} and action in ('storage.file.expired', 'storage.file.purged')
    `.execute(db());
    expect(audits.rows.map((r) => r.action).sort()).toEqual([
      "storage.file.expired",
      "storage.file.purged",
    ]);
    for (const audit of audits.rows) {
      const json = JSON.stringify([audit.before, audit.after]);
      expect(json).not.toContain("storage_uri");
      expect(json).not.toContain("local://");
    }
    const events = await sql<{ payload: Record<string, unknown> }>`
      select payload from outbox_events
      where event_type = 'storage.file.deleted' and payload ->> 'file_public_id' = ${saved.publicId}
        and payload ->> 'reason' = 'retention_purge'
    `.execute(db());
    expect(events.rows).toHaveLength(1);
    expect(JSON.stringify(events.rows[0]!.payload)).not.toContain("storage_uri");
  });

  it("expires via retain_days policy when expires_at is null; fresh files are untouched", async () => {
    const ctx = await setup();
    const stale = await ctx.file({ purpose: "old" });
    const fresh = await ctx.file({ purpose: "new" });
    await ctx.catalog.setRetentionOverride({
      orgId: ctx.orgId,
      namespaceId: 0,
      dataClass: "generic_file",
      retainDays: 1,
      deleteMode: "soft_then_purge",
      actorId: 0,
    });
    await sql`
      update storage_files set created_at = now() - interval '2 days',
        updated_at = now() - interval '2 days'
      where org_id = ${ctx.orgId} and public_id = ${stale.publicId}
    `.execute(db());

    const result = await ctx.cleanup.run({ orgId: ctx.orgId });
    expect(result).toEqual({ expiredFiles: 1, purgedObjects: 1, failed: 0 });
    expect((await ctx.fileRow(stale.publicId)).status).toBe("deleted");
    expect((await ctx.fileRow(fresh.publicId)).status).toBe("active");
  });

  it("tombstone_only marks files expired but keeps rows, storage_uri and objects", async () => {
    const ctx = await setup();
    const saved = await ctx.file();
    const png = Buffer.from("thumb-bytes");
    const derivative = await ctx.files.registerDerivative({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      filePublicId: saved.publicId,
      derivativeKind: "preview",
      body: png,
      mimeType: "text/html",
    });
    await ctx.catalog.setRetentionOverride({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      dataClass: "generic_file",
      retainDays: 1,
      deleteMode: "tombstone_only",
      actorId: 0,
    });
    await ctx.expire(saved.publicId);

    const result = await ctx.cleanup.run({ orgId: ctx.orgId });
    expect(result).toEqual({ expiredFiles: 1, purgedObjects: 0, failed: 0 });

    const row = await ctx.fileRow(saved.publicId);
    expect(row.status).toBe("expired");
    expect(row.storage_uri).not.toBe("");
    expect(ctx.storage.deletedKeys).toEqual([]);
    const derivatives = await sql<{ status: string; storage_uri: string }>`
      select status, storage_uri from media_derivatives where public_id = ${derivative.publicId}
    `.execute(db());
    expect(derivatives.rows[0]!.status).toBe("expired");
    expect(derivatives.rows[0]!.storage_uri).not.toBe("");

    const again = await ctx.cleanup.run({ orgId: ctx.orgId });
    expect(again).toEqual({ expiredFiles: 0, purgedObjects: 0, failed: 0 });
    expect((await ctx.fileRow(saved.publicId)).status).toBe("expired");
  });

  it("object delete failure leaves the row retryable and counted as failed; re-run completes", async () => {
    const ctx = await setup();
    const saved = await ctx.file();
    const key = ctx.storage.keyOf((await ctx.fileRow(saved.publicId)).storage_uri);
    ctx.storage.failingKeys.add(key);
    await ctx.expire(saved.publicId);

    const failed = await ctx.cleanup.run({ orgId: ctx.orgId });
    expect(failed).toEqual({ expiredFiles: 1, purgedObjects: 0, failed: 1 });
    const mid = await ctx.fileRow(saved.publicId);
    expect(mid.status).toBe("expired");
    expect(mid.storage_uri).not.toBe("");

    ctx.storage.failingKeys.clear();
    const done = await ctx.cleanup.run({ orgId: ctx.orgId });
    expect(done).toEqual({ expiredFiles: 0, purgedObjects: 1, failed: 0 });
    expect((await ctx.fileRow(saved.publicId)).status).toBe("deleted");
  });

  it("cleanup without orgId crosses orgs; with orgId leaves other orgs alone", async () => {
    const ctxA = await setup();
    const ctxB = await setup();
    const fileA = await ctxA.file();
    const fileB = await ctxB.file();
    const freshB = await ctxB.file({ purpose: "other" });
    await ctxA.expire(fileA.publicId);
    await ctxB.expire(fileB.publicId);

    // Scoped run only touches its org.
    const scoped = await ctxA.cleanup.run({ orgId: ctxA.orgId });
    expect(scoped.failed).toBe(0);
    expect((await ctxA.fileRow(fileA.publicId)).status).toBe("deleted");
    expect((await ctxB.fileRow(fileB.publicId)).status).toBe("active");

    // Global run reaches the remaining org; earlier tombstone/purge leftovers stay stable.
    const global = await ctxB.cleanup.run();
    expect(global.expiredFiles).toBeGreaterThanOrEqual(1);
    expect(global.purgedObjects).toBeGreaterThanOrEqual(1);
    expect((await ctxB.fileRow(fileB.publicId)).status).toBe("deleted");
    expect((await ctxB.fileRow(freshB.publicId)).status).toBe("active");
  });

  it("unknown retention_class fails safely: row untouched, counted as failed", async () => {
    const ctx = await setup();
    const saved = await ctx.file();
    await sql`
      update storage_files set retention_class = 'not_a_class',
        expires_at = now() - interval '1 hour'
      where org_id = ${ctx.orgId} and public_id = ${saved.publicId}
    `.execute(db());

    const result = await ctx.cleanup.run({ orgId: ctx.orgId });
    expect(result.failed).toBeGreaterThanOrEqual(1);
    expect(result.purgedObjects).toBe(0);
    const row = await ctx.fileRow(saved.publicId);
    expect(row.status).toBe("active");
    expect(row.storage_uri).not.toBe("");
  });
});

describe("storage cleanup job handler", () => {
  const job = (payload: unknown): Job => ({ payload }) as Job;

  it("exposes the maintenance queue and storage_cleanup job type", () => {
    expect(STORAGE_CLEANUP_QUEUE).toBe("maintenance");
    expect(STORAGE_CLEANUP_JOB_TYPE).toBe("storage_cleanup");
  });

  it("parses { orgId, now } and calls the service once", async () => {
    const calls: CleanupInput[] = [];
    const handler = createStorageCleanupHandler({
      cleanup: {
        async run(input: CleanupInput): Promise<CleanupResult> {
          calls.push(input);
          return { expiredFiles: 1, purgedObjects: 2, failed: 0 };
        },
      },
    });
    await handler(job({ orgId: 7, now: "2026-01-01T00:00:00.000Z" }));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.orgId).toBe(7);
    expect((calls[0]!.now as Date).toISOString()).toBe("2026-01-01T00:00:00.000Z");

    await handler(job({}));
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({});
  });

  it("throws when rows failed so the job retries, and rejects bad payloads", async () => {
    const runs: number[] = [];
    const handler = createStorageCleanupHandler({
      cleanup: {
        async run(): Promise<CleanupResult> {
          runs.push(runs.length + 1);
          return { expiredFiles: 0, purgedObjects: 0, failed: 3 };
        },
      },
    });
    await expect(handler(job({}))).rejects.toThrow(/failed=3/);
    await expect(handler(job({ orgId: 1.5 }))).rejects.toThrow();
    await expect(handler(job({ now: "not-a-date" }))).rejects.toThrow();
    expect(runs).toHaveLength(1);
  });
});
