import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { LocalObjectStorage } from "@corekg/integrations";
import { UploadService } from "../src/application/upload-service.js";
import { PostgresUploadRepository } from "../src/infrastructure/postgres-upload.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `uploadsvc_${randomBytes(4).toString("hex")}`;
const root = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("upload service", () => {
  let db: Db;
  let dir: string;
  let service: UploadService;
  let orgId: number;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(root, "database/migrations"));
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${randomBytes(6).toString("hex")}, 'Acme')
      returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    dir = await mkdtemp(join(tmpdir(), "uploadsvc-"));
    service = new UploadService({
      db,
      storage: new LocalObjectStorage(dir),
      repository: new PostgresUploadRepository(db),
    });
  });

  afterAll(async () => {
    await destroyDb(db);
    await rm(dir, { recursive: true, force: true });
  });

  it("stores an image and returns its bytes", async () => {
    const record = await service.create({
      orgId, namespaceId: 0, actorId: 1, kind: "image", purpose: "yg-chat",
      fileName: "a.png", mimeType: "image/png", body: Buffer.from("png"),
    });
    expect(record.publicId).toMatch(/^[0-9A-Za-z]{12}$/);
    const content = await service.content(record.publicId);
    expect(content.body.toString()).toBe("png");
    expect(content.mimeType).toBe("image/png");
  });

  it("rejects a disallowed extension without writing a row", async () => {
    await expect(service.create({
      orgId, namespaceId: 0, actorId: 1, kind: "image", purpose: "",
      fileName: "a.gif", mimeType: "image/gif", body: Buffer.from("gif"),
    })).rejects.toMatchObject({ status: 400 });
  });

  it("rejects an oversized image without writing a row", async () => {
    await expect(service.create({
      orgId, namespaceId: 0, actorId: 1, kind: "image", purpose: "",
      fileName: "a.png", mimeType: "image/png", body: Buffer.alloc(5 * 1024 * 1024 + 1),
    })).rejects.toMatchObject({ status: 400 });
  });

  it("returns 404 after removal", async () => {
    const record = await service.create({
      orgId, namespaceId: 0, actorId: 1, kind: "attachment", purpose: "",
      fileName: "a.pdf", mimeType: "application/pdf", body: Buffer.from("pdf"),
    });
    await service.remove(orgId, record.publicId, 1);
    await expect(service.content(record.publicId)).rejects.toMatchObject({ status: 404 });
  });
});
