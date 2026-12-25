import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, withTransaction, type Db } from "@corekg/framework";
import { PostgresPipelineRepository } from "../src/infrastructure/postgres-pipeline.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `pipeline_repo_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("postgres pipeline repository", () => {
  let db: Db;
  let repo: PostgresPipelineRepository;
  let orgId: number;
  let namespaceId: number;
  let namespaceB: number;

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
    const namespaces = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Team'), (${pid()}, ${orgId}, 'Beta')
      returning id
    `.execute(db);
    namespaceId = Number(namespaces.rows[0]!.id);
    namespaceB = Number(namespaces.rows[1]!.id);
    repo = new PostgresPipelineRepository(db);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("isolates profiles and resolves defaults per namespace", async () => {
    const stages = [
      { kind: "parser" as const, plugin: "parser-router@1.0.0", config: {} },
      { kind: "publisher" as const, plugin: "passage.publish@1.0.0", config: {} },
    ];
    const profileA = await withTransaction(db, (trx) =>
      repo.insertProfile(trx, {
        publicId: pid(),
        orgId,
        namespaceId,
        name: "isolated",
        version: 1,
        purpose: "document_ingestion",
        contentKind: "excel",
        stages,
        isDefault: true,
        createdBy: 0,
      }),
    );
    const profileB = await withTransaction(db, (trx) =>
      repo.insertProfile(trx, {
        publicId: pid(),
        orgId,
        namespaceId: namespaceB,
        name: "isolated",
        version: 1,
        purpose: "custom",
        contentKind: "excel",
        stages,
        isDefault: true,
        createdBy: 0,
      }),
    );

    expect(profileA.purpose).toBe("document_ingestion");
    expect((await repo.findDefaultProfile(namespaceId, "excel"))?.id).toBe(profileA.id);
    expect((await repo.findDefaultProfile(namespaceB, "excel"))?.purpose).toBe("custom");
    expect((await repo.findDefaultProfile(namespaceB, "excel"))?.id).toBe(profileB.id);
    expect((await repo.listProfiles(namespaceId)).map((p) => p.id)).toEqual([profileA.id]);
    expect((await repo.listProfiles(namespaceB)).map((p) => p.id)).toEqual([profileB.id]);
    expect(await repo.findProfileByPublicId(namespaceId, profileB.publicId)).toBeUndefined();

    const rows = await sql<{ namespace_id: string }>`
      select namespace_id from processing_profiles
      where id in (${profileA.id}, ${profileB.id}) order by id
    `.execute(db);
    expect(rows.rows).toEqual([
      { namespace_id: String(namespaceId) },
      { namespace_id: String(namespaceB) },
    ]);
    await sql`delete from processing_profiles where id in (${profileA.id}, ${profileB.id})`.execute(db);
  });

  it("inserts profiles, finds default, and orders steps", async () => {
    const profile = await withTransaction(db, (trx) =>
      repo.insertProfile(trx, {
        publicId: pid(),
        orgId,
        namespaceId,
        name: "default",
        version: 1,
        purpose: "document_ingestion",
        contentKind: "text",
        stages: [
          { kind: "parser", plugin: "parser-router@1.0.0", config: {} },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
        isDefault: true,
        createdBy: 0,
      }),
    );
    expect((await repo.findDefaultProfile(namespaceId, "text"))?.id).toBe(profile.id);
    expect((await repo.listProfiles(namespaceId)).map((p) => p.id)).toEqual([profile.id]);

    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, namespace_id, title, mime_type)
      values (${pid()}, ${orgId}, ${namespaceId}, 'a.txt', 'text/plain') returning id
    `.execute(db);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no, content_hash,
        mime_type, storage_uri
      ) values (
        ${pid()}, ${orgId}, ${namespaceId}, ${Number(document.rows[0]!.id)}, 1,
        ${pid()}, 'text/plain', 'file:///tmp/a.txt'
      ) returning id
    `.execute(db);
    const documentVersionId = Number(version.rows[0]!.id);
    const documentId = Number(document.rows[0]!.id);
    const run = await withTransaction(db, (trx) =>
      repo.createRun(trx, {
        publicId: pid(),
        orgId,
        namespaceId,
        documentId,
        documentVersionId,
        profileId: profile.id,
        profileVersion: profile.version,
        origin: "initial",
        idempotencyKey: "initial",
        fenceToken: 1,
        planSnapshot: { profile: {}, stages: [] },
      }),
    );
    const again = await withTransaction(db, (trx) =>
      repo.createRun(trx, {
        publicId: pid(),
        orgId,
        namespaceId,
        documentId,
        documentVersionId,
        profileId: profile.id,
        profileVersion: profile.version,
        origin: "initial",
        idempotencyKey: "initial",
        fenceToken: 1,
        planSnapshot: {},
      }),
    );
    expect(again.id).toBe(run.id);
    expect((await repo.findRunByIdempotencyKey(documentVersionId, "initial"))?.id).toBe(run.id);
    expect(run.origin).toBe("initial");
    expect(run.idempotencyKey).toBe("initial");
    expect(run.fenceToken).toBe(1);
    expect(run.planSnapshot).toEqual({ profile: {}, stages: [] });

    const reparse = await withTransaction(db, (trx) =>
      repo.createRun(trx, {
        publicId: pid(),
        orgId,
        namespaceId,
        documentId,
        documentVersionId,
        profileId: profile.id,
        profileVersion: profile.version,
        origin: "reparse",
        idempotencyKey: "k1",
        fenceToken: 2,
        planSnapshot: {},
      }),
    );
    expect(reparse.id).not.toBe(run.id);
    expect(reparse.origin).toBe("reparse");
    expect(reparse.fenceToken).toBe(2);

    const steps = await withTransaction(db, (trx) =>
      repo.createSteps(trx, run.id, [
        { kind: "parser", plugin: "parser-router@1.0.0", config: {} },
        { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
      ]),
    );
    expect(steps.map((s) => s.stepNo)).toEqual([1, 2]);
    expect((await repo.findSteps(run.id)).map((s) => s.stepNo)).toEqual([1, 2]);

    await withTransaction(db, (trx) =>
      repo.markStepCompleted(trx, steps[0]!.id, { ir_uri: "file:///ir.json" }),
    );
    const updated = (await repo.findSteps(run.id))[0]!;
    expect(updated.status).toBe("succeeded");
    expect(updated.output).toEqual({ ir_uri: "file:///ir.json" });
    expect(updated.finishedAt).toBeInstanceOf(Date);
    expect(updated.attemptCount).toBe(0);

    const initialArtifact = {
      key: "document_version",
      type: "corekg.document.version",
      schema_version: "1.0",
      cardinality: "one" as const,
      value: { document_version_id: String(documentVersionId), document_id: String(documentId) },
    };
    const irArtifact = {
      key: "ir",
      type: "corekg.document.ir",
      schema_version: "1.0",
      cardinality: "one" as const,
      value: { ir_uri: "file:///ir.json" },
    };
    await withTransaction(db, async (trx) => {
      await repo.insertArtifacts(trx, run.id, null, [initialArtifact]);
      // Same-trx reads see uncommitted inserts; pool reads must not (dedicated connection).
      expect(await repo.findArtifacts(run.id, trx)).toEqual([initialArtifact]);
      expect(await repo.findArtifacts(run.id)).toEqual([]);
      await repo.insertArtifacts(trx, run.id, steps[0]!.id, [irArtifact]);
      expect(await repo.findArtifacts(run.id, trx)).toEqual([initialArtifact, irArtifact]);
      expect(await repo.findArtifacts(run.id)).toEqual([]);
      await repo.updateStepInput(trx, steps[1]!.id, { ir: irArtifact });
    });
    expect(await repo.findArtifacts(run.id)).toEqual([initialArtifact, irArtifact]);
    expect((await repo.findSteps(run.id))[1]!.input).toEqual({ ir: irArtifact });
    const artifactRows = await sql<{
      org_id: string;
      namespace_id: string;
      step_id: string | null;
    }>`
      select org_id, namespace_id, step_id from pipeline_artifacts
      where run_id = ${run.id} order by id
    `.execute(db);
    expect(artifactRows.rows).toEqual([
      { org_id: String(orgId), namespace_id: String(namespaceId), step_id: null },
      { org_id: String(orgId), namespace_id: String(namespaceId), step_id: String(steps[0]!.id) },
    ]);

    const locked = await withTransaction(db, (trx) => repo.lockVersionForStart(trx, documentVersionId));
    expect(locked).toEqual({
      orgId,
      namespaceId,
      documentId,
      generation: 0,
      contentKind: "text",
    });
    const generation = await withTransaction(db, (trx) => repo.bumpGeneration(trx, documentVersionId));
    expect(generation).toBe(1);
    const lockedAgain = await withTransaction(db, (trx) =>
      repo.lockVersionForStart(trx, documentVersionId),
    );
    expect(lockedAgain?.generation).toBe(1);

    const canceled = await withTransaction(db, (trx) =>
      repo.cancelRunningRuns(trx, documentVersionId, `superseded_by:${reparse.publicId}`),
    );
    expect(canceled).toBe(2);
    expect((await repo.findRunByPublicId(namespaceId, run.publicId))?.status).toBe("canceled");
    expect((await repo.findRunById(reparse.id))?.status).toBe("canceled");
    expect((await repo.findRunById(reparse.id))?.error).toBe(
      `superseded_by:${reparse.publicId}`,
    );
  });

  it("tracks attempt lifecycle, leases, retry reset and run resume", async () => {
    const profile = await withTransaction(db, (trx) =>
      repo.insertProfile(trx, {
        publicId: pid(),
        orgId,
        namespaceId,
        name: "attempts",
        version: 1,
        purpose: "document_ingestion",
        contentKind: "text",
        stages: [{ kind: "parser", plugin: "parser-router@1.0.0", config: {} }],
        isDefault: false,
        createdBy: 0,
      }),
    );
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, namespace_id, title, mime_type)
      values (${pid()}, ${orgId}, ${namespaceId}, 'b.txt', 'text/plain') returning id
    `.execute(db);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no, content_hash,
        mime_type, storage_uri
      ) values (
        ${pid()}, ${orgId}, ${namespaceId}, ${Number(document.rows[0]!.id)}, 1,
        ${pid()}, 'text/plain', 'file:///tmp/b.txt'
      ) returning id
    `.execute(db);
    const run = await withTransaction(db, (trx) =>
      repo.createRun(trx, {
        publicId: pid(),
        orgId,
        namespaceId,
        documentId: Number(document.rows[0]!.id),
        documentVersionId: Number(version.rows[0]!.id),
        profileId: profile.id,
        profileVersion: profile.version,
        origin: "initial",
        idempotencyKey: "attempts",
        fenceToken: 1,
        planSnapshot: {},
      }),
    );
    const steps = await withTransaction(db, (trx) =>
      repo.createSteps(trx, run.id, [{ kind: "parser", plugin: "parser-router@1.0.0", config: {} }]),
    );
    const stepId = steps[0]!.id;

    await withTransaction(db, (trx) => repo.markStepRunning(trx, stepId));
    const attemptNo = await withTransaction(db, (trx) => repo.incrementAttemptCount(trx, stepId));
    expect(attemptNo).toBe(1);
    await withTransaction(db, (trx) => repo.createAttempt(trx, { stepId, attemptNo }));
    let history = await repo.findAttempts(stepId);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ stepId, attemptNo: 1, status: "running", error: "" });
    expect(history[0]!.startedAt).toBeInstanceOf(Date);
    expect(history[0]!.finishedAt).toBeNull();
    expect(history[0]!.leaseExpiresAt).toBeInstanceOf(Date);
    expect(history[0]!.leaseExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    const runningStep = (await repo.findSteps(run.id))[0]!;
    expect(runningStep.attemptCount).toBe(1);
    expect(runningStep.leaseExpiresAt).toBeInstanceOf(Date);

    // Re-delivered attempt creation must not duplicate or renumber the row.
    await withTransaction(db, (trx) => repo.createAttempt(trx, { stepId, attemptNo }));
    expect(await repo.findAttempts(stepId)).toHaveLength(1);

    await withTransaction(db, (trx) =>
      repo.completeAttempt(trx, { stepId, attemptNo, status: "failed", error: "boom" }),
    );
    history = await repo.findAttempts(stepId);
    expect(history[0]).toMatchObject({ status: "failed", error: "boom" });
    expect(history[0]!.finishedAt).toBeInstanceOf(Date);
    expect((await repo.findSteps(run.id))[0]!.leaseExpiresAt).toBeNull();

    await withTransaction(db, (trx) => repo.markStepFailed(trx, stepId, "boom"));
    expect(await withTransaction(db, (trx) => repo.resetStepForRetry(trx, stepId))).toBe(true);
    expect(await withTransaction(db, (trx) => repo.resetStepForRetry(trx, stepId))).toBe(false);
    const retryNo = await withTransaction(db, (trx) => repo.incrementAttemptCount(trx, stepId));
    expect(retryNo).toBe(2);
    await withTransaction(db, async (trx) => {
      await repo.markStepRunning(trx, stepId);
      await repo.createAttempt(trx, { stepId, attemptNo: retryNo });
    });
    history = await repo.findAttempts(stepId);
    expect(history.map((attempt) => [attempt.attemptNo, attempt.status])).toEqual([
      [1, "failed"],
      [2, "running"],
    ]);

    // A stale attempt failure must not clobber the newer running attempt.
    expect(await withTransaction(db, (trx) => repo.markStepFailed(trx, stepId, "stale", 1))).toBe(false);
    expect((await repo.findSteps(run.id))[0]!.status).toBe("running");

    expect(await repo.findExpiredAttempts(new Date(), 10)).toEqual([]);
    await sql`
      update pipeline_step_attempts set lease_expires_at = now() - interval '1 minute'
      where step_id = ${stepId} and attempt_no = 2
    `.execute(db);
    expect(await repo.findExpiredAttempts(new Date(), 10)).toEqual([
      { stepId, runId: run.id, attemptNo: 2 },
    ]);
    expect(await withTransaction(db, (trx) => repo.expireAttempt(trx, stepId, 2))).toBe(true);
    expect(await withTransaction(db, (trx) => repo.expireAttempt(trx, stepId, 2))).toBe(false);
    expect((await repo.findAttempts(stepId))[1]).toMatchObject({
      status: "timed_out",
      error: "lease_expired",
    });

    // The matching attempt still fails the step; omitting the guard keeps legacy behavior.
    expect(await withTransaction(db, (trx) => repo.markStepFailed(trx, stepId, "lease_expired", 2))).toBe(true);
    expect((await repo.findSteps(run.id))[0]).toMatchObject({ status: "failed", error: "lease_expired" });

    await withTransaction(db, (trx) => repo.finishRun(trx, run.id, "failed", "lease_expired"));
    const locked = await withTransaction(db, (trx) => repo.findRunByIdForUpdate(trx, run.id));
    expect(locked?.status).toBe("failed");
    expect(await withTransaction(db, (trx) => repo.resumeRunForRetry(trx, run.id, 1))).toBe(true);
    expect(await withTransaction(db, (trx) => repo.resumeRunForRetry(trx, run.id, 1))).toBe(false);
    const resumed = await repo.findRunById(run.id);
    expect(resumed).toMatchObject({ status: "running", error: "", currentStep: 1 });
    expect(resumed!.finishedAt).toBeNull();
  });
});
