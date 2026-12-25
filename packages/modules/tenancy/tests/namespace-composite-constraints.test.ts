import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const schema = `nscomposite_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

async function expectReject(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toThrow();
}

describe.skipIf(!url)("namespace composite constraints", () => {
  let db: Db;
  let orgId: number;
  let nsA: number;
  let nsB: number;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values ('orgCmp', 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const a = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values ('nsCmpA', ${orgId}, 'Alpha') returning id
    `.execute(db);
    nsA = Number(a.rows[0]!.id);
    const b = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values ('nsCmpB', ${orgId}, 'Beta') returning id
    `.execute(db);
    nsB = Number(b.rows[0]!.id);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("declares composite unique keys, composite foreign keys and namespace FKs", async () => {
    const constraints = await sql<{ conname: string; contype: string }>`
      select c.conname, c.contype
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
      where n.nspname = ${schema}
    `.execute(db);
    const names = new Set(constraints.rows.map((row) => row.conname));
    for (const table of [
      "documents",
      "document_versions",
      "document_nodes",
      "passages",
      "chunks",
      "evidences",
      "sources",
      "processing_profiles",
      "pipeline_runs",
      "pipeline_steps",
      "pipeline_artifacts",
      "tag_groups",
      "tags",
      "lexicon_entries",
    ]) {
      expect(names.has(`uk_${table}_namespace_id`), table).toBe(true);
    }
    for (const name of [
      "fk_pipeline_runs_namespace",
      "fk_pipeline_steps_namespace",
      "fk_tag_groups_namespace",
      "fk_tags_namespace",
      "fk_lexicon_entries_namespace",
      "fk_document_versions_namespace_document",
      "fk_passages_namespace_version",
      "fk_passages_namespace_run",
      "fk_chunks_namespace_passage",
      "fk_evidences_namespace_passage",
      "fk_pipeline_artifacts_namespace_run",
      "fk_tags_namespace_group",
      "fk_lexicon_entries_namespace_parent",
    ]) {
      expect(names.has(name), name).toBe(true);
    }
  });

  it("rejects cross-namespace references across the core chain", async () => {
    await sql`
      insert into documents (id, public_id, org_id, namespace_id, title)
      values (1, 'docCmp01', ${orgId}, ${nsA}, 'doc')
    `.execute(db);
    await sql`
      insert into document_versions (
        id, public_id, org_id, namespace_id, document_id, version_no,
        content_hash, storage_uri
      ) values (1, 'verCmp01', ${orgId}, ${nsA}, 1, 1, 'hash-1', 's3://1')
    `.execute(db);
    await expectReject(sql`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no,
        content_hash, storage_uri
      ) values ('verCmp02', ${orgId}, ${nsB}, 1, 2, 'hash-2', 's3://2')
    `.execute(db));

    await sql`
      insert into passages (
        id, public_id, org_id, namespace_id, document_id,
        document_version_id, section_no, status
      ) values (1, 'pasCmp01', ${orgId}, ${nsA}, 1, 1, 1, 'active')
    `.execute(db);
    await expectReject(sql`
      insert into passages (
        public_id, org_id, namespace_id, document_id,
        document_version_id, section_no, status
      ) values ('pasCmp02', ${orgId}, ${nsB}, 1, 1, 1, 'active')
    `.execute(db));

    await sql`
      insert into chunks (
        id, public_id, org_id, namespace_id, document_id,
        document_version_id, passage_id, sequence
      ) values (1, 'chkCmp01', ${orgId}, ${nsA}, 1, 1, 1, 1)
    `.execute(db);
    await expectReject(sql`
      insert into chunks (
        public_id, org_id, namespace_id, document_id,
        document_version_id, passage_id, sequence
      ) values ('chkCmp02', ${orgId}, ${nsB}, 1, 1, 1, 2)
    `.execute(db));

    await sql`
      insert into evidences (
        id, public_id, org_id, namespace_id, document_id,
        document_version_id, passage_id, block_id, evidence_type
      ) values (1, 'eviCmp01', ${orgId}, ${nsA}, 1, 1, 1, 'b1', 'document_passage')
    `.execute(db);
    await expectReject(sql`
      insert into evidences (
        public_id, org_id, namespace_id, document_id,
        document_version_id, passage_id, block_id, evidence_type
      ) values ('eviCmp02', ${orgId}, ${nsB}, 1, 1, 1, 'b2', 'document_passage')
    `.execute(db));

    await sql`
      insert into processing_profiles (
        id, public_id, org_id, namespace_id, name, version, stages
      ) values (1, 'profCmp01', ${orgId}, ${nsA}, 'default', 1, '[]'::jsonb)
    `.execute(db);
    await sql`
      insert into pipeline_runs (
        id, public_id, org_id, namespace_id, document_id,
        document_version_id, profile_id, profile_version,
        origin, idempotency_key
      ) values (1, 'runCmp01', ${orgId}, ${nsA}, 1, 1, 1, 1, 'initial', 'initial')
    `.execute(db);
    await sql`
      insert into pipeline_steps (
        id, public_id, org_id, namespace_id, run_id, step_no,
        kind, plugin, plugin_version
      ) values (1, 'stepCmp01', ${orgId}, ${nsA}, 1, 1, 'parser', 'parser-router', '1.0.0')
    `.execute(db);
    await expectReject(sql`
      insert into pipeline_steps (
        public_id, org_id, namespace_id, run_id, step_no,
        kind, plugin, plugin_version
      ) values ('stepCmp02', ${orgId}, ${nsB}, 1, 2, 'index', 'x', '1.0.0')
    `.execute(db));
    await expectReject(sql`
      insert into pipeline_artifacts (
        public_id, org_id, namespace_id, run_id, "key", type,
        schema_version, cardinality
      ) values ('artCmp02', ${orgId}, ${nsB}, 1, 'x', 't', '1.0', 'one')
    `.execute(db));
    await expectReject(sql`
      insert into passages (
        public_id, org_id, namespace_id, document_id,
        document_version_id, section_no, run_id
      ) values ('pasCmp03', ${orgId}, ${nsB}, 1, 1, 2, 1)
    `.execute(db));

    await sql`
      insert into tag_groups (id, public_id, org_id, namespace_id, name)
      values (1, 'tgCmp01', ${orgId}, ${nsA}, 'group')
    `.execute(db);
    await expectReject(sql`
      insert into tags (public_id, org_id, namespace_id, group_id, name)
      values ('tagCmp02', ${orgId}, ${nsB}, 1, 'tag')
    `.execute(db));

    await sql`
      insert into lexicon_entries (id, public_id, org_id, namespace_id, kind, word)
      values (1, 'lexCmp01', ${orgId}, ${nsA}, 'major', 'root')
    `.execute(db);
    await expectReject(sql`
      insert into lexicon_entries (public_id, org_id, namespace_id, kind, word, parent_id)
      values ('lexCmp02', ${orgId}, ${nsB}, 'synonym', 'child', 1)
    `.execute(db));
  });
});
