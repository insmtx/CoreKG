import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { PostgresPassageSearch } from "../src/infrastructure/postgres-passage-search.js";
import type { PassageSearchFilter } from "../src/application/search-port.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `passage_search_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("passage search", () => {
  let db: Db;
  let orgId: number;
  let otherOrgId: number;
  let spaceId: number;
  let sameOrgSpaceId: number;
  let otherSpaceId: number;
  let profileId: number;

  const queryVector = JSON.stringify(Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0)));
  const farVector = JSON.stringify(Array.from({ length: 1024 }, (_, index) => (index === 1 ? 1 : 0)));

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
    const other = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Other') returning id
    `.execute(db);
    otherOrgId = Number(other.rows[0]!.id);
    spaceId = await createSpace(orgId, "Team");
    sameOrgSpaceId = await createSpace(orgId, "Second team");
    otherSpaceId = await createSpace(otherOrgId, "Other team");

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
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  async function createSpace(org: number, name: string): Promise<number> {
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${org}, ${name}) returning id
    `.execute(db);
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${org}, ${Number(workspace.rows[0]!.id)}, ${name}) returning id
    `.execute(db);
    return Number(space.rows[0]!.id);
  }

  interface Seeded {
    documentId: number;
    versionId: number;
    passageId: number;
    chunkId: number;
  }

  async function seed(input: {
    content: string;
    space?: number;
    org?: number;
    status?: "active" | "invalid";
    visibility?: "space" | "restricted";
    aclRead?: number[];
    aclTruncated?: boolean;
    chunStatus?: string;
    current?: boolean;
    vector?: string;
  }): Promise<Seeded> {
    const org = input.org ?? orgId;
    const space = input.space ?? spaceId;
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, space_id, title, mime_type, status)
      values (
        ${pid()}, ${org}, ${space}, ${input.content}, 'text/plain',
        ${input.status === "invalid" ? "deleted" : "active"}
      ) returning id
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        storage_uri, mime_type, content_kind, parse_status, index_status, status
      ) values (
        ${pid()}, ${org}, ${space}, ${documentId}, 1, ${pid()},
        'file:///tmp/source.txt', 'text/plain', 'text', 'parsed', 'indexed',
        ${input.status ?? "active"}
      ) returning id
    `.execute(db);
    const versionId = Number(version.rows[0]!.id);
    if (input.current !== false) {
      await sql`
        update documents set current_version_id = ${versionId} where id = ${documentId}
      `.execute(db);
    }
    const passage = await sql<{ id: string }>`
      insert into passages (
        public_id, org_id, space_id, document_id, document_version_id,
        section_no, content, content_type, status
      ) values (
        ${pid()}, ${org}, ${space}, ${documentId}, ${versionId},
        1, ${input.content}, 'text', ${input.status === "invalid" ? "invalid" : "active"}
      ) returning id
    `.execute(db);
    const passageId = Number(passage.rows[0]!.id);
    const chunk = await sql<{ id: string }>`
      insert into chunks (
        public_id, org_id, space_id, document_id, document_version_id, passage_id,
        profile_id, sequence, content, visibility, acl_read, acl_truncated, status
      ) values (
        ${pid()}, ${org}, ${space}, ${documentId}, ${versionId}, ${passageId},
        ${input.vector === undefined ? null : profileId}, 0, ${input.content},
        ${input.visibility ?? "space"}, ${input.aclRead ?? []}::bigint[],
        ${input.aclTruncated ?? false}, ${input.chunStatus ?? "embedded"}
      ) returning id
    `.execute(db);
    const chunkId = Number(chunk.rows[0]!.id);
    if (input.vector !== undefined) {
      await sql`
        insert into chunk_vectors (chunk_id, profile_id, embedding)
        values (${chunkId}, ${profileId}, ${input.vector}::vector)
      `.execute(db);
    }
    return { documentId, versionId, passageId, chunkId };
  }

  function filter(overrides: Partial<PassageSearchFilter> = {}): PassageSearchFilter {
    return {
      orgId,
      namespaceIds: [spaceId],
      deniedDocumentIds: [],
      subjectIds: [9],
      query: "reimbursement",
      limit: 20,
      profileId,
      ...overrides,
    };
  }

  it("reports vector availability", async () => {
    expect(await new PostgresPassageSearch(db).vectorAvailable()).toEqual({
      enabled: true,
      reason: "",
    });
  });

  it("finds keyword hits scoped by org, space, version and status", async () => {
    const search = new PostgresPassageSearch(db);
    const live = await seed({ content: "reimbursement policy" });
    const deleted = await seed({ content: "reimbursement deleted", status: "invalid" });
    const oldVersion = await seed({ content: "reimbursement old", current: false });
    const foreign = await seed({ content: "reimbursement foreign", space: otherSpaceId });

    const hits = await search.keyword(filter());
    expect(hits.map((hit) => hit.chunkId)).toEqual([live.chunkId]);
    void [deleted, oldVersion, foreign];

    const denied = await search.keyword(filter({ deniedDocumentIds: [live.documentId] }));
    expect(denied).toEqual([]);
  });

  it("scopes keyword hits to the requested namespaces", async () => {
    const search = new PostgresPassageSearch(db);
    const first = await seed({ content: "namespacescope alpha" });
    const second = await seed({
      content: "namespacescope beta",
      space: sameOrgSpaceId,
    });

    const hitsA = await search.keyword(filter({ query: "namespacescope" }));
    expect(hitsA.map((hit) => hit.chunkId)).toEqual([first.chunkId]);
    expect(hitsA[0]!.namespaceId).toBe(spaceId);

    const hitsB = await search.keyword(
      filter({ query: "namespacescope", namespaceIds: [sameOrgSpaceId] }),
    );
    expect(hitsB.map((hit) => hit.chunkId)).toEqual([second.chunkId]);
    expect(hitsB[0]!.namespaceId).toBe(sameOrgSpaceId);
  });

  it("applies visibility and acl_read inside SQL", async () => {
    const search = new PostgresPassageSearch(db);
    const restricted = await seed({
      content: "reimbursement restricted",
      visibility: "restricted",
      aclRead: [9],
    });
    const hidden = await seed({
      content: "reimbursement hidden",
      visibility: "restricted",
      aclRead: [10],
    });

    const hits = await search.keyword(filter());
    expect(hits.map((hit) => hit.chunkId)).toContain(restricted.chunkId);
    expect(hits.map((hit) => hit.chunkId)).not.toContain(hidden.chunkId);
  });

  it("keeps acl_truncated rows so the caller can fall back to per-document checks", async () => {
    const search = new PostgresPassageSearch(db);
    const truncated = await seed({
      content: "reimbursement truncated",
      visibility: "restricted",
      aclRead: [],
      aclTruncated: true,
    });
    const hits = await search.keyword(filter());
    expect(hits.find((hit) => hit.chunkId === truncated.chunkId)?.aclTruncated).toBe(true);
  });

  it("only searches the current active version of an active document", async () => {
    const search = new PostgresPassageSearch(db);
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, space_id, title, mime_type)
      values (${pid()}, ${orgId}, ${spaceId}, 'Versioned', 'text/plain') returning id
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);
    const ids: number[] = [];
    for (const versionNo of [1, 2]) {
      const version = await sql<{ id: string }>`
        insert into document_versions (
          public_id, org_id, space_id, document_id, version_no, content_hash,
          storage_uri, mime_type, content_kind, parse_status, index_status, status
        ) values (
          ${pid()}, ${orgId}, ${spaceId}, ${documentId}, ${versionNo}, ${pid()},
          'file:///tmp/source.txt', 'text/plain', 'text', 'parsed', 'indexed',
          ${versionNo === 1 ? "superseded" : "active"}
        ) returning id
      `.execute(db);
      const versionId = Number(version.rows[0]!.id);
      ids.push(versionId);
      const passage = await sql<{ id: string }>`
        insert into passages (
          public_id, org_id, space_id, document_id, document_version_id,
          section_no, content, status
        ) values (
          ${pid()}, ${orgId}, ${spaceId}, ${documentId}, ${versionId}, 1,
          ${`currentversiononly version ${versionNo}`},
          ${versionNo === 1 ? "invalid" : "active"}
        ) returning id
      `.execute(db);
      await sql`
        insert into chunks (
          public_id, org_id, space_id, document_id, document_version_id, passage_id,
          sequence, content, status
        ) values (
          ${pid()}, ${orgId}, ${spaceId}, ${documentId}, ${versionId},
          ${Number(passage.rows[0]!.id)}, 0,
          ${`currentversiononly version ${versionNo}`}, 'lexical'
        )
      `.execute(db);
    }
    await sql`
      update documents set current_version_id = ${ids[1]!} where id = ${documentId}
    `.execute(db);

    const hits = await search.keyword(filter({ query: "currentversiononly" }));
    expect(hits).toHaveLength(1);
    expect(hits[0]!.documentVersionId).toBe(ids[1]);
  });

  it("ranks vector hits by cosine distance", async () => {
    const search = new PostgresPassageSearch(db);
    const near = await seed({
      content: "vector near",
      chunStatus: "embedded",
      vector: queryVector,
    });
    const far = await seed({ content: "vector far", chunStatus: "embedded", vector: farVector });

    const hits = await search.vector(filter({ query: "vector" }), JSON.parse(queryVector) as number[]);
    const ids = hits.map((hit) => hit.chunkId);
    expect(ids.indexOf(near.chunkId)).toBeLessThan(ids.indexOf(far.chunkId));
  });

  it("uses the tsv/trigram and HNSW indexes", async () => {
    await seed({ content: "reimbursement index proof", vector: queryVector });
    const plan = await explain(
      db,
      sql`
        select c.id from chunks c
        where c.org_id = ${orgId}
          and (c.content_tsv @@ plainto_tsquery('simple', 'reimbursement')
            or c.content % 'reimbursement'
            or c.content ilike '%reimbursement%')
        limit 20
      `,
    );
    expect(plan).toMatch(/idx_chunks_tsv|idx_chunks_trgm/);

    const vectorPlan = await explain(
      db,
      sql`
        select cv.chunk_id from chunk_vectors cv
        order by cv.embedding <=> ${queryVector}::vector
        limit 10
      `,
    );
    expect(vectorPlan).toContain("idx_chunk_vectors_hnsw");
  });
});

async function explain(db: Db, statement: ReturnType<typeof sql>): Promise<string> {
  return db.transaction().execute(async (trx) => {
    await sql`set local enable_seqscan = off`.execute(trx);
    const result = await sql<{ "QUERY PLAN": unknown }>`explain (format json) ${statement}`.execute(
      trx,
    );
    return JSON.stringify(result.rows[0]!["QUERY PLAN"]);
  });
}
