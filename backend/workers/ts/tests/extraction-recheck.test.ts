import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  createDb,
  destroyDb,
  runMigrations,
  type Db,
  type Job,
} from "@corekg/framework";
import { EXTRACT_JOB_TYPE } from "@corekg/extraction";
import { createWorkerComponents, type WorkerComponents } from "../src/handlers.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `worker_acl_test_${randomBytes(4).toString("hex")}`;
const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

/** Worker consumption must recheck access; revocation stops the job with 403. */
describe.skipIf(url === undefined)("worker extraction permission recheck", () => {
  let db: Db;
  let components: WorkerComponents;

  beforeAll(async () => {
    const admin = createDb(url!);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url!);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(import.meta.dirname, "../../../../database/migrations"));
    components = createWorkerComponents(db, {});
  });

  afterAll(async () => {
    if (components !== undefined) await components.close();
    if (db !== undefined) await destroyDb(db);
    if (url === undefined) return;
    const admin = createDb(url);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  async function seedRun(): Promise<{ runId: number; namespaceId: number; documentId: number }> {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${id()}, ${`org ${id()}`}) returning id
    `.execute(db);
    const orgId = Number(org.rows[0]!.id);
    const user = await sql<{ id: string }>`
      insert into users (public_id, org_id, email)
      values (${id()}, ${orgId}, ${`${id()}@example.test`}) returning id
    `.execute(db);
    const userId = Number(user.rows[0]!.id);
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${id()}, ${orgId}, ${id()}) returning id
    `.execute(db);
    const namespaceId = Number(ns.rows[0]!.id);
    const ontology = await sql<{ id: string }>`
      insert into ontologies (public_id, layer, org_id, name)
      values (${id()}, 'customer', ${orgId}, ${id()}) returning id
    `.execute(db);
    const ontologyId = Number(ontology.rows[0]!.id);
    await sql`insert into ontology_classes (ontology_id, name) values (${ontologyId}, 'Person')`.execute(db);
    const graph = await sql<{ id: string }>`
      insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, status)
      values (${id()}, ${orgId}, ${namespaceId}, ${ontologyId}, ${id()}, 'active') returning id
    `.execute(db);
    const graphId = Number(graph.rows[0]!.id);
    const doc = await sql<{ id: string }>`
      insert into documents (public_id, org_id, namespace_id, title, status, created_by)
      values (${id()}, ${orgId}, ${namespaceId}, 'doc', 'active', ${userId}) returning id
    `.execute(db);
    const documentId = Number(doc.rows[0]!.id);
    const version = await sql<{ id: string }>`
      insert into document_versions
        (public_id, org_id, namespace_id, document_id, version_no, content_hash, storage_uri)
      values (${id()}, ${orgId}, ${namespaceId}, ${documentId}, 1, ${id()}, 's3://test') returning id
    `.execute(db);
    const versionId = Number(version.rows[0]!.id);
    await sql`
      insert into passages
        (public_id, org_id, namespace_id, document_id, document_version_id, section_no, content, status)
      values (${id()}, ${orgId}, ${namespaceId}, ${documentId}, ${versionId}, 1, 'some text', 'active')
    `.execute(db);
    const run = await sql<{ id: string }>`
      insert into extraction_runs
        (public_id, org_id, namespace_id, graph_id, document_id, document_version_id,
         pipeline_version, prompt_version, created_by)
      values (${id()}, ${orgId}, ${namespaceId}, ${graphId}, ${documentId}, ${versionId}, 'v1', 'v1', ${userId})
      returning id
    `.execute(db);
    return { runId: Number(run.rows[0]!.id), namespaceId, documentId };
  }

  const jobFor = (runId: number): Job => ({ id: 1, payload: { runId } }) as Job;

  async function expectStopped(runId: number, status: number): Promise<void> {
    await expect(components.handlers[EXTRACT_JOB_TYPE]!(jobFor(runId))).rejects.toSatisfy(
      (error: unknown) => {
        expect(error).toBeInstanceOf(AppError);
        expect(error).toMatchObject({ status });
        return true;
      },
    );
    const row = await sql<{ status: string }>`
      select status from extraction_runs where id = ${runId}
    `.execute(db);
    expect(row.rows[0]!.status).toBe("queued");
    const candidates = await sql<{ count: string }>`
      select count(*)::text as count from candidates where run_id = ${runId}
    `.execute(db);
    expect(Number(candidates.rows[0]!.count)).toBe(0);
  }

  it("stops with 403 when the namespace was archived after enqueue", async () => {
    const { runId, namespaceId } = await seedRun();
    await sql`update namespaces set status = 'archived' where id = ${namespaceId}`.execute(db);
    await expectStopped(runId, 403);
  });

  it("stops when the semantic.graph plugin was disabled after enqueue", async () => {
    const { runId, namespaceId } = await seedRun();
    const org = await sql<{ org_id: string }>`
      select org_id from namespaces where id = ${namespaceId}
    `.execute(db);
    await sql`
      insert into namespace_plugins (public_id, org_id, namespace_id, plugin_key, plugin_version, enabled)
      values (${id()}, ${Number(org.rows[0]!.org_id)}, ${namespaceId}, 'semantic.graph', '1.0.0', false)
    `.execute(db);
    await expectStopped(runId, 409);
  });

  it("stops with 403 when the source document was deleted after enqueue", async () => {
    const { runId, documentId } = await seedRun();
    await sql`update documents set status = 'deleted', deleted_at = now() where id = ${documentId}`.execute(db);
    await expectStopped(runId, 403);
  });
});
