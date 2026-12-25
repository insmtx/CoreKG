import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createDb, destroyDb, runMigrations } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const migrationsDir = join(import.meta.dirname, "../../../../database/migrations");
const schema = `pipeline_migrations_${randomBytes(4).toString("hex")}`;

async function expectReject(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toThrow();
}

describe.skipIf(!url)("pipeline migrations", () => {
  it("creates pipeline contract, run idempotency, artifact and staged passage schema", { timeout: 30_000 }, async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    const db = createDb(scoped.toString());
    try {
      await runMigrations(db, migrationsDir);

      const tables = await sql<{ table_name: string }>`
        select table_name from information_schema.tables
        where table_schema = ${schema}
          and table_name in (
            'processing_profiles','pipeline_runs','pipeline_steps',
            'pipeline_artifacts','pipeline_step_attempts'
          )
      `.execute(db);
      expect(tables.rows.map((row) => row.table_name).sort()).toEqual([
        "pipeline_artifacts",
        "pipeline_runs",
        "pipeline_step_attempts",
        "pipeline_steps",
        "processing_profiles",
      ]);

      const column = await sql<{ column_name: string; column_default: string }>`
        select column_name, column_default from information_schema.columns
        where table_schema = ${schema} and table_name = 'document_versions'
          and column_name = 'profile_version'
      `.execute(db);
      expect(column.rows).toHaveLength(1);

      const columns = await sql<{
        table_name: string;
        column_name: string;
        data_type: string;
        character_maximum_length: number | null;
        is_nullable: string;
        column_default: string | null;
      }>`
        select table_name, column_name, data_type, character_maximum_length,
               is_nullable, column_default
        from information_schema.columns
        where table_schema = ${schema}
          and (
            (table_name = 'processing_profiles' and column_name = 'purpose')
            or (table_name = 'pipeline_runs' and column_name in ('origin','idempotency_key','fence_token','plan_snapshot'))
            or (table_name = 'document_versions' and column_name in ('pipeline_generation','published_run_id'))
            or (table_name = 'pipeline_steps' and column_name in ('attempt_count','lease_expires_at'))
            or (table_name = 'pipeline_artifacts' and column_name in (
              'public_id','org_id','namespace_id','run_id','step_id','key','type',
              'schema_version','cardinality','value','created_at'
            ))
            or (table_name = 'pipeline_step_attempts' and column_name in (
              'step_id','attempt_no','status','error','started_at','finished_at','lease_expires_at'
            ))
            or (table_name in ('passages','chunks') and column_name = 'run_id')
          )
        order by table_name, column_name
      `.execute(db);
      const byColumn = new Map(
        columns.rows.map((row) => [`${row.table_name}.${row.column_name}`, row]),
      );
      const expectedColumnCount =
        1 + 4 + 2 + 2 + 11 + 7 + 2;
      expect(byColumn.size).toBe(expectedColumnCount);

      expect(byColumn.get("processing_profiles.purpose")).toMatchObject({
        data_type: "character varying",
        character_maximum_length: 32,
        is_nullable: "NO",
      });
      expect(byColumn.get("processing_profiles.purpose")?.column_default).toContain(
        "document_ingestion",
      );
      expect(byColumn.get("pipeline_runs.idempotency_key")).toMatchObject({
        data_type: "character varying",
        character_maximum_length: 128,
        is_nullable: "NO",
      });
      expect(byColumn.get("pipeline_runs.plan_snapshot")?.column_default).toContain("{}");
      expect(byColumn.get("document_versions.published_run_id")?.is_nullable).toBe("YES");
      expect(byColumn.get("pipeline_steps.lease_expires_at")?.is_nullable).toBe("YES");

      const indexes = await sql<{ tablename: string; indexname: string; indexdef: string }>`
        select tablename, indexname, indexdef from pg_indexes
        where schemaname = ${schema}
      `.execute(db);
      const indexNames = new Set(indexes.rows.map((row) => row.indexname));
      expect(indexNames.has("uk_pipeline_runs_version")).toBe(false);
      for (const name of [
        "uk_pipeline_runs_idempotency",
        "idx_pipeline_runs_version_order",
        "uk_pipeline_artifacts_public_id",
        "uk_pipeline_artifacts_run_key",
        "idx_pipeline_artifacts_run",
        "idx_pipeline_artifacts_step",
        "idx_pipeline_artifacts_namespace",
        "uk_pipeline_step_attempts_step_no",
        "idx_passages_run",
        "idx_passages_version_run",
        "idx_chunks_run",
      ]) {
        expect(indexNames.has(name), name).toBe(true);
      }
      const sectionIndex = indexes.rows.find((row) => row.indexname === "uk_passages_section");
      expect(sectionIndex?.indexdef).toContain("run_id");
      expect(sectionIndex?.indexdef.toUpperCase()).toContain("NULLS NOT DISTINCT");

      const constraints = await sql<{
        conname: string;
        contype: string;
        confdeltype: string | null;
      }>`
        select c.conname, c.contype, c.confdeltype
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = ${schema}
      `.execute(db);
      const byConstraint = new Map(
        constraints.rows.map((row) => [row.conname, row]),
      );
      for (const name of [
        "ck_processing_profiles_purpose",
        "ck_pipeline_runs_origin",
        "ck_pipeline_artifacts_cardinality",
        "ck_pipeline_step_attempts_status",
        "fk_passages_run",
        "fk_chunks_run",
      ]) {
        expect(byConstraint.has(name), name).toBe(true);
      }
      expect(byConstraint.get("fk_passages_run")?.confdeltype).toBe("r");
      expect(byConstraint.get("fk_chunks_run")?.confdeltype).toBe("r");

      const passageStatusCheck = await sql<{ definition: string }>`
        select pg_get_constraintdef(c.oid) as definition
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = ${schema} and c.conname = 'ck_passages_status'
      `.execute(db);
      expect(passageStatusCheck.rows[0]?.definition).toContain("staged");

      await sql`
        insert into organizations (id, public_id, name)
        values (1, 'org0000000000001', 'Org')
      `.execute(db);
      await sql`
        insert into namespaces (id, public_id, org_id, name)
        values (1, 'ns00000000000001', 1, 'ns')
      `.execute(db);
      await sql`
        insert into documents (id, public_id, org_id, namespace_id, title)
        values (1, 'doc0000000000001', 1, 1, 'doc')
      `.execute(db);
      await sql`
        insert into document_versions (
          id, public_id, org_id, namespace_id, document_id, version_no,
          content_hash, storage_uri
        ) values (1, 'ver0000000000001', 1, 1, 1, 1, 'hash-1', 's3://bucket/1')
      `.execute(db);
      await sql`
        insert into processing_profiles (
          id, public_id, org_id, namespace_id, name, version, stages
        ) values (1, 'prof000000000001', 1, 1, 'default', 1, '[]'::jsonb)
      `.execute(db);

      const purpose = await sql<{ purpose: string }>`
        select purpose from processing_profiles where id = 1
      `.execute(db);
      expect(purpose.rows[0]?.purpose).toBe("document_ingestion");
      await expectReject(sql`
        insert into processing_profiles (
          public_id, org_id, namespace_id, name, version, stages, purpose
        ) values ('prof000000000002', 1, 1, 'bad', 1, '[]'::jsonb, 'other')
      `.execute(db));

      const versionState = await sql<{
        pipeline_generation: string;
        published_run_id: string | null;
      }>`
        select pipeline_generation::text, published_run_id::text
        from document_versions where id = 1
      `.execute(db);
      expect(versionState.rows[0]).toEqual({
        pipeline_generation: "0",
        published_run_id: null,
      });

      await sql`
        insert into pipeline_runs (
          id, public_id, org_id, namespace_id, document_id,
          document_version_id, profile_id, profile_version,
          origin, idempotency_key
        ) values (1, 'run0000000000001', 1, 1, 1, 1, 1, 1, 'initial', 'initial')
      `.execute(db);
      const run = await sql<{
        origin: string;
        idempotency_key: string;
        fence_token: string;
        plan_snapshot: unknown;
      }>`
        select origin, idempotency_key, fence_token::text, plan_snapshot
        from pipeline_runs where id = 1
      `.execute(db);
      expect(run.rows[0]).toEqual({
        origin: "initial",
        idempotency_key: "initial",
        fence_token: "0",
        plan_snapshot: {},
      });
      await expectReject(sql`
        insert into pipeline_runs (
          public_id, org_id, namespace_id, document_id,
          document_version_id, profile_id, profile_version,
          origin, idempotency_key
        ) values ('run0000000000002', 1, 1, 1, 1, 1, 1, 'initial', 'initial')
      `.execute(db));
      await sql`
        insert into pipeline_runs (
          id, public_id, org_id, namespace_id, document_id,
          document_version_id, profile_id, profile_version,
          origin, idempotency_key
        ) values (3, 'run0000000000003', 1, 1, 1, 1, 1, 1, 'reparse', 'reparse:1')
      `.execute(db);
      await expectReject(sql`
        insert into pipeline_runs (
          public_id, org_id, namespace_id, document_id,
          document_version_id, profile_id, profile_version,
          origin, idempotency_key
        ) values ('run0000000000004', 1, 1, 1, 1, 1, 1, 'bogus', 'bogus')
      `.execute(db));

      await sql`
        insert into pipeline_steps (
          id, public_id, org_id, namespace_id, run_id, step_no,
          kind, plugin, plugin_version
        ) values (1, 'step000000000001', 1, 1, 1, 1, 'parser', 'parser-router', '1.0.0')
      `.execute(db);
      const step = await sql<{ attempt_count: number; lease_expires_at: string | null }>`
        select attempt_count, lease_expires_at from pipeline_steps where id = 1
      `.execute(db);
      expect(step.rows[0]).toEqual({ attempt_count: 0, lease_expires_at: null });

      await sql`
        insert into pipeline_artifacts (
          id, public_id, org_id, namespace_id, run_id, step_id,
          "key", type, schema_version, cardinality, value
        ) values (
          1, 'art0000000000001', 1, 1, 1, 1, 'ir', 'corekg.document.ir',
          '1.0', 'one', '{"ir_uri":"s3://ir"}'::jsonb
        )
      `.execute(db);
      await expectReject(sql`
        insert into pipeline_artifacts (
          public_id, org_id, namespace_id, run_id, step_id,
          "key", type, schema_version, cardinality
        ) values (
          'art0000000000002', 1, 1, 1, 1, 'ir', 'corekg.document.ir', '1.0', 'one'
        )
      `.execute(db));
      await sql`
        insert into pipeline_artifacts (
          id, public_id, org_id, namespace_id, run_id, step_id,
          "key", type, schema_version, cardinality, value
        ) values (
          3, 'art0000000000003', 1, 1, 3, null, 'document_version',
          'corekg.document.version', '1.0', 'one', '{"document_version_id":1}'::jsonb
        )
      `.execute(db);
      await expectReject(sql`
        insert into pipeline_artifacts (
          public_id, org_id, namespace_id, run_id, "key", type,
          schema_version, cardinality
        ) values (
          'art0000000000004', 1, 1, 3, 'bad', 'corekg.bad', '1.0', 'some'
        )
      `.execute(db));

      await sql`
        insert into pipeline_step_attempts (step_id, attempt_no, status, lease_expires_at)
        values (1, 1, 'running', now() + interval '1 minute')
      `.execute(db);
      await expectReject(sql`
        insert into pipeline_step_attempts (step_id, attempt_no)
        values (1, 1)
      `.execute(db));
      await sql`
        insert into pipeline_step_attempts (step_id, attempt_no, status, finished_at, error)
        values (1, 2, 'failed', now(), 'boom')
      `.execute(db);
      await expectReject(sql`
        insert into pipeline_step_attempts (step_id, attempt_no, status)
        values (1, 3, 'bogus')
      `.execute(db));
      await expectReject(sql`
        insert into pipeline_step_attempts (step_id, attempt_no)
        values (1, 0)
      `.execute(db));
      await expectReject(sql`
        update pipeline_steps set attempt_count = -1 where id = 1
      `.execute(db));
      await expectReject(sql`
        update pipeline_steps set status = 'bogus' where id = 1
      `.execute(db));
      await expectReject(sql`
        insert into pipeline_runs (
          public_id, org_id, namespace_id, document_id,
          document_version_id, profile_id, profile_version,
          origin, idempotency_key, fence_token
        ) values ('run0000000000005', 1, 1, 1, 1, 1, 1, 'reparse', 'neg-fence', -1)
      `.execute(db));
      await expectReject(sql`
        update document_versions set pipeline_generation = -1 where id = 1
      `.execute(db));

      await sql`
        insert into passages (
          id, public_id, org_id, namespace_id, document_id,
          document_version_id, section_no, status, run_id
        ) values (1, 'pas0000000000001', 1, 1, 1, 1, 1, 'staged', 1)
      `.execute(db);
      await sql`
        insert into passages (
          id, public_id, org_id, namespace_id, document_id,
          document_version_id, section_no, status, run_id
        ) values (2, 'pas0000000000002', 1, 1, 1, 1, 1, 'active', null)
      `.execute(db);
      await expectReject(sql`
        insert into passages (
          public_id, org_id, namespace_id, document_id,
          document_version_id, section_no, status, run_id
        ) values ('pas0000000000003', 1, 1, 1, 1, 1, 'active', null)
      `.execute(db));
      await expectReject(sql`
        insert into passages (
          public_id, org_id, namespace_id, document_id,
          document_version_id, section_no, status, run_id
        ) values ('pas0000000000004', 1, 1, 1, 1, 2, 'bogus', null)
      `.execute(db));
      // Different runs may stage the same section; one run may not duplicate it.
      await sql`
        insert into passages (
          id, public_id, org_id, namespace_id, document_id,
          document_version_id, section_no, status, run_id
        ) values (3, 'pas0000000000003', 1, 1, 1, 1, 1, 'staged', 3)
      `.execute(db);
      await expectReject(sql`
        insert into passages (
          public_id, org_id, namespace_id, document_id,
          document_version_id, section_no, status, run_id
        ) values ('pas0000000000005', 1, 1, 1, 1, 1, 'staged', 3)
      `.execute(db));
      // Direct (NULL-run) rows keep per-chunker section numbering.
      await sql`
        insert into passages (
          id, public_id, org_id, namespace_id, document_id,
          document_version_id, section_no, status, run_id, chunker_version
        ) values (4, 'pas0000000000006', 1, 1, 1, 1, 1, 'active', null, 'v2')
      `.execute(db);

      await sql`
        insert into chunks (
          id, public_id, org_id, namespace_id, document_id,
          document_version_id, passage_id, sequence, run_id
        ) values (1, 'chk0000000000001', 1, 1, 1, 1, 1, 1, 1)
      `.execute(db);
      const chunkRun = await sql<{ run_id: string }>`
        select run_id::text from chunks where id = 1
      `.execute(db);
      expect(chunkRun.rows[0]?.run_id).toBe("1");

      await expectReject(sql`delete from pipeline_runs where id = 1`.execute(db));
    } finally {
      await destroyDb(db);
      const root = createDb(url as string);
      await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
      await destroyDb(root);
    }
  });
});
