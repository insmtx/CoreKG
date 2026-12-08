import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createId, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { PostgresPipelineRepository } from "../src/infrastructure/postgres-pipeline.repository.js";
import type { Trx } from "../src/application/ports.js";
import type { StageSpec } from "../src/domain/profile.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `pipeline_repo_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const stages: StageSpec[] = [
  { kind: "parser", plugin: "markdown@1.0.0", config: { ocr: false } },
  { kind: "index", plugin: "vector@2.1.0", config: {} },
  { kind: "publisher", plugin: "kg@1.0.0", config: {} },
];

describe.skipIf(!url)("pipeline repository", () => {
  let db: Db;
  let repo: PostgresPipelineRepository;
  let orgId: number;
  let spaceId: number;

  const trx = <T>(fn: (trx: Trx) => Promise<T>): Promise<T> => db.transaction().execute(fn);

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    repo = new PostgresPipelineRepository(db);

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'Main') returning id
    `.execute(db);
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${createId()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, 'Team') returning id
    `.execute(db);
    spaceId = Number(space.rows[0]!.id);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("inserts a profile and resolves the active default", async () => {
    const inserted = await trx((t) =>
      repo.insertProfile(t, {
        orgId,
        spaceId,
        name: "text-default",
        version: 1,
        contentKind: "text",
        stages,
        isDefault: true,
      }),
    );
    expect(inserted.publicId).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(inserted.stages).toEqual(stages);

    const found = await repo.findDefaultProfile(spaceId, "text");
    expect(found).toEqual(inserted);
    expect(await repo.findProfileByPublicId(spaceId, inserted.publicId)).toEqual(inserted);
    expect((await repo.listProfiles(spaceId)).map((profile) => profile.id)).toContain(inserted.id);

    const version = await trx((t) => repo.nextProfileVersion(t, spaceId, "text-default"));
    expect(version).toBe(2);
    const second = await trx((t) =>
      repo.insertProfile(t, {
        orgId,
        spaceId,
        name: "text-default",
        version,
        contentKind: "text",
        stages,
        isDefault: false,
      }),
    );
    await trx((t) => repo.setDefault(t, spaceId, "text", second.id));
    expect((await repo.findDefaultProfile(spaceId, "text"))?.id).toBe(second.id);
  });

  it("refuses to set an archived profile as default without losing the current default", async () => {
    const active = await trx((t) =>
      repo.insertProfile(t, {
        orgId,
        spaceId,
        name: "excel-default",
        version: 1,
        contentKind: "excel",
        stages,
        isDefault: true,
      }),
    );
    const archived = await trx((t) =>
      repo.insertProfile(t, {
        orgId,
        spaceId,
        name: "excel-old",
        version: 1,
        contentKind: "excel",
        stages,
        isDefault: false,
      }),
    );
    await sql`update processing_profiles set status = 'archived' where id = ${archived.id}`.execute(db);

    await expect(
      trx((t) => repo.setDefault(t, spaceId, "excel", archived.id)),
    ).rejects.toThrow(`setDefault: profile ${archived.id} is not an active profile`);
    expect((await repo.findDefaultProfile(spaceId, "excel"))?.id).toBe(active.id);
  });

  it("creates a run with ordered steps and records completion", async () => {
    const profile = await trx((t) =>
      repo.insertProfile(t, {
        orgId,
        spaceId,
        name: "run-profile",
        version: 1,
        contentKind: "text",
        stages,
        isDefault: false,
      }),
    );
    const run = await trx((t) =>
      repo.createRun(t, {
        orgId,
        spaceId,
        documentId: 1,
        documentVersionId: 1,
        profileId: profile.id,
        profileVersion: profile.version,
      }),
    );
    expect(run.status).toBe("running");

    const steps = await trx((t) => repo.createSteps(t, run.id, stages));
    expect(steps.map((step) => step.stepNo)).toEqual([1, 2, 3]);
    expect(steps.map((step) => step.plugin)).toEqual(["markdown", "vector", "kg"]);
    expect(steps[0]).toMatchObject({ pluginVersion: "1.0.0", config: { ocr: false } });
    expect(steps[1]).toMatchObject({ pluginVersion: "2.1.0", status: "pending" });

    const hashes = await sql<{ config_hash: string }>`
      select config_hash from pipeline_steps where run_id = ${run.id} order by step_no asc
    `.execute(db);
    expect(hashes.rows).toHaveLength(3);
    expect(hashes.rows.every((row) => /^[0-9a-f]{64}$/.test(row.config_hash))).toBe(true);

    expect((await repo.findSteps(run.id)).map((step) => step.stepNo)).toEqual([1, 2, 3]);
    expect((await repo.findRunByPublicId(spaceId, run.publicId))?.id).toBe(run.id);
    expect((await repo.findRunByVersion(1, profile.version))?.id).toBe(run.id);

    await trx((t) => repo.markStepRunning(t, steps[0]!.id));
    expect((await repo.findSteps(run.id))[0]!.status).toBe("running");

    const output = { uri: "s3://out/ir.json", passages: 2 };
    await trx((t) => repo.markStepCompleted(t, steps[0]!.id, output));
    const completed = (await repo.findSteps(run.id))[0]!;
    expect(completed.status).toBe("succeeded");
    const stored = await sql<{ output_ref: unknown }>`
      select output_ref from pipeline_steps where id = ${steps[0]!.id}
    `.execute(db);
    expect(stored.rows[0]!.output_ref).toEqual(output);

    await trx((t) => repo.finishRun(t, run.id, "succeeded", ""));
    const finished = await repo.findRunByPublicId(spaceId, run.publicId);
    expect(finished).toMatchObject({ status: "succeeded", error: "" });
    expect(finished?.finishedAt).not.toBeNull();
  });
});
