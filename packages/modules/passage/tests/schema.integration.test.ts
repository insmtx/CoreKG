import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const schema = `passage_schema_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("passage schema", () => {
  let db: Db;
  let orgId: number;
  let spaceId: number;
  let documentId: number;
  let versionId: number;
  let profileId: number;
  let hasVectors = false;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema},public`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Main') returning id
    `.execute(db);
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, 'Team') returning id
    `.execute(db);
    spaceId = Number(space.rows[0]!.id);

    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, space_id, title, mime_type)
      values (${pid()}, ${orgId}, ${spaceId}, 'Guide', 'text/plain') returning id
    `.execute(db);
    documentId = Number(document.rows[0]!.id);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        storage_uri, mime_type
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${documentId}, 1, ${pid()},
        'file:///tmp/guide.txt', 'text/plain'
      ) returning id
    `.execute(db);
    versionId = Number(version.rows[0]!.id);

    const provider = await sql<{ id: string }>`
      insert into model_providers (public_id, org_id, name, base_url)
      values (${pid()}, ${orgId}, 'Local', 'http://127.0.0.1:8000') returning id
    `.execute(db);
    const profile = await sql<{ id: string }>`
      insert into model_profiles (public_id, org_id, provider_id, scene, model, dimensions)
      values (${pid()}, ${orgId}, ${Number(provider.rows[0]!.id)}, 'embedding', 'bge-m3', 1024)
      returning id
    `.execute(db);
    profileId = Number(profile.rows[0]!.id);

    const vectors = await sql<{ exists: boolean }>`
      select to_regclass('chunk_vectors') is not null as exists
    `.execute(db);
    hasVectors = vectors.rows[0]?.exists ?? false;
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  async function addPassage(sectionNo = 1): Promise<number> {
    const result = await sql<{ id: string }>`
      insert into passages (
        public_id, org_id, space_id, document_id, document_version_id, section_no,
        heading_path, content, content_type, token_count, page_start, page_end, block_refs
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${documentId}, ${versionId}, ${sectionNo},
        array['Guide', 'Expenses'], 'Reimbursement policy', 'text', 4, 1, 1, array['b1']
      ) returning id
    `.execute(db);
    return Number(result.rows[0]!.id);
  }

  async function addChunk(
    passageId: number,
    sequence = 0,
    profile: number | null = null,
    content = "Reimbursement policy",
  ): Promise<number> {
    const result = await sql<{ id: string }>`
      insert into chunks (
        public_id, org_id, space_id, document_id, document_version_id, passage_id,
        profile_id, sequence, content, token_count, status
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${documentId}, ${versionId}, ${passageId},
        ${profile}, ${sequence}, ${content}, 4, 'lexical'
      ) returning id
    `.execute(db);
    return Number(result.rows[0]!.id);
  }

  it("creates the three tables and generated tsv", async () => {
    const passageId = await addPassage();
    const chunkId = await addChunk(passageId);
    const row = await sql<{ hit: boolean; id: number; tsv: string }>`
      select id, content_tsv::text as tsv,
        content_tsv @@ plainto_tsquery('simple', 'reimbursement') as hit
      from chunks where id = ${chunkId}
    `.execute(db);
    expect(row.rows[0]!.hit).toBe(true);
    expect(row.rows[0]!.tsv).toContain("reimburs");
  });

  it("supports trigram matching for Chinese text without a segmenter", async () => {
    const passageId = await addPassage(2);
    await addChunk(passageId, 0, null, "差旅报销标准");
    const row = await sql<{ hit: boolean; substring_hit: boolean }>`
      select (content::text % '差旅报销'::text) as hit,
             (content::text like '%报销%') as substring_hit
      from chunks
      where passage_id = ${passageId}
    `.execute(db);
    expect(row.rows[0]!.hit).toBe(true);
    expect(row.rows[0]!.substring_hit).toBe(true);
  });

  it("enforces one passage per version/section and one chunk per sequence", async () => {
    const passageId = await addPassage(3);
    await expect(addPassage(3)).rejects.toThrow();
    await addChunk(passageId, 0);
    await expect(addChunk(passageId, 0)).rejects.toThrow();
    await expect(addChunk(passageId, 0, profileId)).resolves.toEqual(expect.any(Number));
  });

  it("stores a 1024-dimension vector and uses it for cosine search", async () => {
    if (!hasVectors) {
      return;
    }
    const passageId = await addPassage(4);
    const chunkId = await addChunk(passageId, 0, profileId);
    await sql`
      insert into chunk_vectors (chunk_id, profile_id, embedding)
      values (
        ${chunkId}, ${profileId},
        array_fill(0.1::real, array[1024])::vector
      )
    `.execute(db);
    const row = await sql<{ distance: number | string }>`
      select embedding <=> array_fill(0.1::real, array[1024])::vector as distance
      from chunk_vectors where chunk_id = ${chunkId}
    `.execute(db);
    expect(Number(row.rows[0]!.distance)).toBeCloseTo(0, 5);
    await expect(
      sql`
        insert into chunk_vectors (chunk_id, profile_id, embedding)
        values (${chunkId}, ${profileId}, array_fill(0.1::real, array[1024])::vector)
      `.execute(db),
    ).rejects.toThrow();
  });

  it("cascades passage, chunk and vector rows when the version is deleted", async () => {
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, space_id, title, mime_type)
      values (${pid()}, ${orgId}, ${spaceId}, 'Temp', 'text/plain') returning id
    `.execute(db);
    const tempDocument = Number(document.rows[0]!.id);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        storage_uri, mime_type
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${tempDocument}, 1, ${pid()},
        'file:///tmp/temp.txt', 'text/plain'
      ) returning id
    `.execute(db);
    const tempVersion = Number(version.rows[0]!.id);
    const passage = await sql<{ id: string }>`
      insert into passages (
        public_id, org_id, space_id, document_id, document_version_id, section_no, content
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${tempDocument}, ${tempVersion}, 1, 'temp'
      ) returning id
    `.execute(db);
    const passageId = Number(passage.rows[0]!.id);
    const chunk = await sql<{ id: string }>`
      insert into chunks (
        public_id, org_id, space_id, document_id, document_version_id, passage_id,
        sequence, content
      ) values (
        ${pid()}, ${orgId}, ${spaceId}, ${tempDocument}, ${tempVersion}, ${passageId},
        0, 'temp'
      ) returning id
    `.execute(db);
    if (hasVectors) {
      await sql`
        insert into chunk_vectors (chunk_id, profile_id, embedding)
        values (${Number(chunk.rows[0]!.id)}, ${profileId}, array_fill(0.1::real, array[1024])::vector)
      `.execute(db);
    }

    await sql`delete from document_versions where id = ${tempVersion}`.execute(db);
    const counts = await sql<{ passages: string; chunks: string }>`
      select
        (select count(*) from passages where document_version_id = ${tempVersion}) as passages,
        (select count(*) from chunks where document_version_id = ${tempVersion}) as chunks
    `.execute(db);
    expect(counts.rows[0]).toEqual({ passages: "0", chunks: "0" });
    if (hasVectors) {
      const vectors = await sql<{ count: string }>`
        select count(*) as count from chunk_vectors where chunk_id = ${Number(chunk.rows[0]!.id)}
      `.execute(db);
      expect(vectors.rows[0]!.count).toBe("0");
    }
  });

  it("rejects invalid enum values", async () => {
    await expect(
      sql`
        insert into passages (
          public_id, org_id, space_id, document_id, document_version_id, section_no,
          content_type
        ) values (
          ${pid()}, ${orgId}, ${spaceId}, ${documentId}, ${versionId}, 99, 'video'
        )
      `.execute(db),
    ).rejects.toThrow();
  });
});
