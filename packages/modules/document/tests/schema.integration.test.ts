import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const schema = `documents_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("document schema", () => {
  let db: Db;
  let orgId: number;
  let namespaceId: number;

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
    orgId = Number(org.rows[0]!.id);
    const namespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Team') returning id
    `.execute(db);
    namespaceId = Number(namespace.rows[0]!.id);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  async function addDocument(input: { sourceId?: number } = {}): Promise<number> {
    const result = await sql<{ id: string }>`
      insert into documents (public_id, org_id, namespace_id, source_id, title, mime_type)
      values (${pid()}, ${orgId}, ${namespaceId}, ${input.sourceId ?? null}, 'Report', 'text/plain')
      returning id
    `.execute(db);
    return Number(result.rows[0]!.id);
  }

  async function addVersion(documentId: number, contentHash = pid()): Promise<number> {
    const result = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no, content_hash,
        storage_uri, mime_type
      ) values (
        ${pid()}, ${orgId}, ${namespaceId}, ${documentId}, 1, ${contentHash},
        'file:///tmp/report.txt', 'text/plain'
      ) returning id
    `.execute(db);
    return Number(result.rows[0]!.id);
  }

  async function addEvidence(documentId: number, versionId: number, blockId: string): Promise<void> {
    await sql`
      insert into evidences (
        public_id, org_id, namespace_id, document_id, document_version_id, block_id,
        evidence_type, content, content_hash
      ) values (
        ${pid()}, ${orgId}, ${namespaceId}, ${documentId}, ${versionId}, ${blockId},
        'document_passage', 'hello', ${pid()}
      )
    `.execute(db);
  }

  it("rejects a second version with the same content hash", async () => {
    const documentId = await addDocument();
    const hash = `hash_${pid()}`;
    await addVersion(documentId, hash);
    await expect(addVersion(documentId, hash)).rejects.toThrow();
  });

  it("allows the same content hash in another document", async () => {
    const hash = `hash_${pid()}`;
    await addVersion(await addDocument(), hash);
    await expect(addVersion(await addDocument(), hash)).resolves.toEqual(expect.any(Number));
  });

  it("rejects duplicate node names in one directory and at the root", async () => {
    const documentA = await addDocument();
    const documentB = await addDocument();
    const documentC = await addDocument();
    const root = await sql<{ id: string }>`
      insert into document_nodes (public_id, org_id, namespace_id, name, is_dir)
      values (${pid()}, ${orgId}, ${namespaceId}, 'Root', true) returning id
    `.execute(db);
    const rootId = Number(root.rows[0]!.id);

    await sql`
      insert into document_nodes (public_id, org_id, namespace_id, document_id, parent_id, name)
      values (${pid()}, ${orgId}, ${namespaceId}, ${documentA}, ${rootId}, 'same.txt')
    `.execute(db);
    await expect(
      sql`
        insert into document_nodes (public_id, org_id, namespace_id, document_id, parent_id, name)
        values (${pid()}, ${orgId}, ${namespaceId}, ${documentB}, ${rootId}, 'same.txt')
      `.execute(db),
    ).rejects.toThrow();

    await sql`
      insert into document_nodes (public_id, org_id, namespace_id, document_id, name)
      values (${pid()}, ${orgId}, ${namespaceId}, ${documentB}, 'root.txt')
    `.execute(db);
    await expect(
      sql`
        insert into document_nodes (public_id, org_id, namespace_id, document_id, name)
        values (${pid()}, ${orgId}, ${namespaceId}, ${documentC}, 'root.txt')
      `.execute(db),
    ).rejects.toThrow();
  });

  it("rejects a node that is both a directory and a document", async () => {
    const documentId = await addDocument();
    await expect(
      sql`
        insert into document_nodes (public_id, org_id, namespace_id, document_id, name, is_dir)
        values (${pid()}, ${orgId}, ${namespaceId}, ${documentId}, 'both', true)
      `.execute(db),
    ).rejects.toThrow();
  });

  it("keeps one evidence per locator and blocks deleting its version", async () => {
    const documentId = await addDocument();
    const versionId = await addVersion(documentId);
    await addEvidence(documentId, versionId, "b1");
    await expect(addEvidence(documentId, versionId, "b1")).rejects.toThrow();
    await expect(
      sql`delete from document_versions where id = ${versionId}`.execute(db),
    ).rejects.toThrow();
  });

  it("rejects invalid enum values", async () => {
    const documentId = await addDocument();
    await expect(
      sql`
        insert into document_versions (
          public_id, org_id, namespace_id, document_id, version_no, content_hash,
          storage_uri, parse_status
        ) values (
          ${pid()}, ${orgId}, ${namespaceId}, ${documentId}, 9, ${pid()},
          'file:///tmp/x', 'broken'
        )
      `.execute(db),
    ).rejects.toThrow();
  });

  it("links documents to sources and allows one running sync per source", async () => {
    const source = await sql<{ id: string }>`
      insert into sources (public_id, org_id, namespace_id, source_type, name)
      values (${pid()}, ${orgId}, ${namespaceId}, 'file', 'Uploads') returning id
    `.execute(db);
    const sourceId = Number(source.rows[0]!.id);
    await expect(addDocument({ sourceId })).resolves.toEqual(expect.any(Number));

    await sql`
      insert into sync_records (public_id, org_id, namespace_id, source_id)
      values (${pid()}, ${orgId}, ${namespaceId}, ${sourceId})
    `.execute(db);
    await expect(
      sql`
        insert into sync_records (public_id, org_id, namespace_id, source_id)
        values (${pid()}, ${orgId}, ${namespaceId}, ${sourceId})
      `.execute(db),
    ).rejects.toThrow();
  });
});
