import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { ARTIFACTS } from "@corekg/contracts";
import {
  PostgresOutboxWriter,
  createDb,
  createPluginCatalog,
  destroyDb,
  runMigrations,
  type Db,
  type PluginCatalog,
  type StepArtifact,
} from "@corekg/framework";
import {
  PipelineOrchestrator,
  PostgresDocumentVersionPort,
  PostgresPipelineRepository,
  ProfileService,
  type PipelineStartInput,
} from "../src/index.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `pipeline_conc_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

/** Same contracts as the production manifests (parser-router / index / publish). */
function catalog(): PluginCatalog {
  return createPluginCatalog([
    {
      key: "parser-router",
      version: "1.0.0",
      kinds: ["parser"],
      configSchema: z.strictObject({
        chain: z.array(z.enum(["mineru", "plaintext", "excel", "docx", "pptx", "html"])).min(1),
      }),
      inputs: [ARTIFACTS.documentVersion],
      outputs: [ARTIFACTS.ir],
      supports: ["text", "excel"],
      stage: true,
    },
    {
      key: "passage.index",
      version: "1.0.0",
      kinds: ["index"],
      configSchema: z.strictObject({ chunkerVersion: z.string().min(1) }),
      inputs: [ARTIFACTS.ir],
      outputs: [ARTIFACTS.passages],
      supports: ["text"],
      stage: true,
    },
    {
      key: "passage.publish",
      version: "1.0.0",
      kinds: ["publisher"],
      configSchema: z.strictObject({}),
      inputs: [ARTIFACTS.documentVersion, ARTIFACTS.passages],
      outputs: [ARTIFACTS.publishedVersion],
      supports: ["text"],
      stage: true,
    },
  ]);
}

const artifact = (
  contract: (typeof ARTIFACTS)["ir"],
  value: unknown,
): StepArtifact => ({
  key: contract.key,
  type: contract.type,
  schema_version: contract.schemaVersion,
  cardinality: contract.cardinality,
  value,
});

describe.skipIf(!url)("pipeline concurrency and recovery", () => {
  let db: Db;
  let repo: PostgresPipelineRepository;
  let orch: PipelineOrchestrator;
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
      insert into namespaces (public_id, org_id, name) values (${pid()}, ${orgId}, 'Team') returning id
    `.execute(db);
    namespaceId = Number(namespace.rows[0]!.id);
    repo = new PostgresPipelineRepository(db);
    orch = new PipelineOrchestrator({
      db,
      repository: repo,
      outbox: new PostgresOutboxWriter(),
      catalog: catalog(),
      documentVersions: new PostgresDocumentVersionPort(db),
    });
  }, 60_000);

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  async function createVersion(title: string): Promise<{ documentId: number; versionId: number }> {
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, namespace_id, title, mime_type)
      values (${pid()}, ${orgId}, ${namespaceId}, ${title}, 'text/plain') returning id
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no, content_hash,
        mime_type, storage_uri, content_kind, parse_status, status
      ) values (
        ${pid()}, ${orgId}, ${namespaceId}, ${documentId}, 1, ${pid()},
        'text/plain', 'file:///tmp/source.txt', 'text', 'parsed', 'active'
      ) returning id
    `.execute(db);
    return { documentId, versionId: Number(version.rows[0]!.id) };
  }

  function startInput(
    ids: { documentId: number; versionId: number },
    origin: PipelineStartInput["origin"],
    idempotencyKey?: string,
  ): PipelineStartInput {
    return {
      origin,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      orgId,
      namespaceId,
      documentId: ids.documentId,
      versionId: ids.versionId,
      mimeType: "text/plain",
      fileName: "a.txt",
      contentKind: "text",
    };
  }

  async function eventCount(runId: number, eventType: string): Promise<number> {
    const row = await sql<{ count: string }>`
      select count(*) as count from outbox_events
      where event_type = ${eventType} and payload->>'run_id' = ${String(runId)}
    `.execute(db);
    return Number(row.rows[0]!.count);
  }

  async function generationOf(versionId: number): Promise<number> {
    const row = await sql<{ pipeline_generation: string }>`
      select pipeline_generation from document_versions where id = ${versionId}
    `.execute(db);
    return Number(row.rows[0]!.pipeline_generation);
  }

  it("concurrent initial starts with the same key produce exactly one run", async () => {
    const ids = await createVersion("concurrent-initial.txt");
    const [first, second] = await Promise.all([
      orch.start(startInput(ids, "initial")),
      orch.start(startInput(ids, "initial")),
    ]);
    expect(second.id).toBe(first.id);
    expect(second.publicId).toBe(first.publicId);

    const runs = await sql<{ count: string }>`
      select count(*) as count from pipeline_runs where document_version_id = ${ids.versionId}
    `.execute(db);
    expect(runs.rows[0]!.count).toBe("1");
    expect(await generationOf(ids.versionId)).toBe(1);
    const run = (await repo.findRunById(first.id))!;
    expect(run).toMatchObject({ origin: "initial", idempotencyKey: "initial", fenceToken: 1, status: "running" });

    const steps = await repo.findSteps(run.id);
    expect(steps.map((step) => [step.stepNo, step.status])).toEqual([
      [1, "running"],
      [2, "pending"],
      [3, "pending"],
    ]);
    expect(steps[0]!.attemptCount).toBe(1);
    expect(await repo.findAttempts(steps[0]!.id)).toMatchObject([{ attemptNo: 1, status: "running" }]);
    expect(await eventCount(run.id, "pipeline.run.started")).toBe(1);
    expect(await eventCount(run.id, "pipeline.step.requested")).toBe(1);
    expect((await repo.findArtifacts(run.id)).map((entry) => entry.key)).toEqual(["document_version"]);
    const snapshot = run.planSnapshot as { stages: unknown[] };
    expect(snapshot.stages).toHaveLength(3);
  });

  it("concurrent reparses with different keys leave only the latest generation running", async () => {
    const ids = await createVersion("concurrent-reparse.txt");
    const initial = await orch.start(startInput(ids, "initial"));
    const [a, b] = await Promise.all([
      orch.start(startInput(ids, "reparse", "race-a")),
      orch.start(startInput(ids, "reparse", "race-b")),
    ]);
    expect(a.id).not.toBe(b.id);
    expect(a.id).not.toBe(initial.id);

    const runs = await Promise.all(
      [initial.id, a.id, b.id].map(async (id) => (await repo.findRunById(id))!),
    );
    expect(await generationOf(ids.versionId)).toBe(3);
    expect(runs.map((run) => run.fenceToken).sort((x, y) => x - y)).toEqual([1, 2, 3]);
    const winner = runs.find((run) => run.status === "running")!;
    expect(winner.fenceToken).toBe(3);
    expect([a.id, b.id]).toContain(winner.id);
    const loser = runs.find((run) => run.id !== initial.id && run.id !== winner.id)!;
    expect(loser.status).toBe("canceled");
    expect(loser.error).toBe(`superseded_by:${winner.publicId}`);
    const middle = runs.find((run) => run.fenceToken === 2)!;
    const initialFresh = runs.find((run) => run.id === initial.id)!;
    expect(initialFresh.status).toBe("canceled");
    expect(initialFresh.error).toBe(`superseded_by:${middle.publicId}`);

    for (const run of runs) {
      expect(await eventCount(run.id, "pipeline.run.started")).toBe(1);
      expect(await eventCount(run.id, "pipeline.step.requested")).toBe(1);
      expect((await repo.findSteps(run.id)).map((step) => step.stepNo)).toEqual([1, 2, 3]);
    }
    const winnerSteps = await repo.findSteps(winner.id);
    expect(winnerSteps[0]!.status).toBe("running");
    expect(winnerSteps[0]!.attemptCount).toBe(1);
  });

  it("duplicate completed events advance once and keep one artifact row per key", async () => {
    const ids = await createVersion("duplicate-completed.txt");
    const run = await orch.start(startInput(ids, "initial"));
    const steps = await repo.findSteps(run.id);
    const ir = artifact(ARTIFACTS.ir, { ir_uri: "file:///ir.json" });
    const completed = (stepId: number, stepNo: number, artifacts: StepArtifact[]) => ({
      run_id: String(run.id),
      step_id: String(stepId),
      step_no: stepNo,
      attempt_no: 1,
      artifacts,
    });

    // Sequential re-delivery of the same completion.
    await orch.handleCompleted(completed(steps[0]!.id, 1, [ir]));
    await orch.handleCompleted(completed(steps[0]!.id, 1, [ir]));
    let after = await repo.findSteps(run.id);
    expect(after.map((step) => step.status)).toEqual(["succeeded", "running", "pending"]);
    expect(await eventCount(run.id, "pipeline.step.requested")).toBe(2);
    expect((await repo.findArtifacts(run.id)).map((entry) => entry.key)).toEqual([
      "document_version",
      "ir",
    ]);
    expect(await repo.findAttempts(steps[0]!.id)).toMatchObject([{ attemptNo: 1, status: "succeeded" }]);

    // Concurrent re-delivery: the guarded step update must serialize both callers.
    const passages = artifact(ARTIFACTS.passages, { version_id: String(ids.versionId), passage_count: 2, chunk_count: 4 });
    await Promise.all([
      orch.handleCompleted(completed(steps[1]!.id, 2, [passages])),
      orch.handleCompleted(completed(steps[1]!.id, 2, [passages])),
    ]);
    after = await repo.findSteps(run.id);
    expect(after.map((step) => step.status)).toEqual(["succeeded", "succeeded", "running"]);
    expect(await eventCount(run.id, "pipeline.step.requested")).toBe(3);
    expect(await repo.findAttempts(steps[1]!.id)).toMatchObject([{ attemptNo: 1, status: "succeeded" }]);
    const ledger = await repo.findArtifacts(run.id);
    expect(ledger.map((entry) => entry.key)).toEqual(["document_version", "ir", "passages"]);
    const duplicates = await sql<{ count: string }>`
      select count(*) as count from (
        select "key" from pipeline_artifacts where run_id = ${run.id}
        group by "key" having count(*) > 1
      ) repeated
    `.execute(db);
    expect(duplicates.rows[0]!.count).toBe("0");

    const published = artifact(ARTIFACTS.publishedVersion, { version_id: String(ids.versionId), run_id: String(run.id) });
    await orch.handleCompleted(completed(steps[2]!.id, 3, [published]));
    await orch.handleCompleted(completed(steps[2]!.id, 3, [published]));
    expect((await repo.findRunById(run.id))!.status).toBe("succeeded");
    expect(await eventCount(run.id, "pipeline.run.completed")).toBe(1);
    expect((await repo.findArtifacts(run.id)).map((entry) => entry.key)).toEqual([
      "document_version",
      "ir",
      "passages",
      "published_version",
    ]);
  });

  it("ignores stale attempt events after retry and accepts the new attempt", async () => {
    const ids = await createVersion("stale-attempt.txt");
    const run = await orch.start(startInput(ids, "initial"));
    const steps = await repo.findSteps(run.id);
    const stepId = steps[0]!.id;
    await orch.handleFailed({
      run_id: String(run.id),
      step_id: String(stepId),
      step_no: 1,
      attempt_no: 1,
      error: "boom",
    });
    expect((await repo.findRunById(run.id))!.status).toBe("failed");
    const retried = await orch.retryStep(run.publicId, namespaceId);
    expect(retried.id).toBe(run.id);
    expect(retried.status).toBe("running");
    expect(await repo.findAttempts(stepId)).toMatchObject([
      { attemptNo: 1, status: "failed", error: "boom" },
      { attemptNo: 2, status: "running" },
    ]);
    const requested = await sql<{ payload: { attempt_no: number } }>`
      select payload from outbox_events
      where event_type = 'pipeline.step.requested' and payload->>'run_id' = ${String(run.id)}
      order by id desc limit 1
    `.execute(db);
    expect(requested.rows[0]!.payload.attempt_no).toBe(2);

    const ir = artifact(ARTIFACTS.ir, { ir_uri: "file:///ir.json" });
    const eventsBefore = await eventCount(run.id, "pipeline.step.requested");
    await orch.handleCompleted({
      run_id: String(run.id),
      step_id: String(stepId),
      step_no: 1,
      attempt_no: 1,
      artifacts: [ir],
    });
    await orch.handleFailed({
      run_id: String(run.id),
      step_id: String(stepId),
      step_no: 1,
      attempt_no: 1,
      error: "late",
    });
    expect(await eventCount(run.id, "pipeline.step.requested")).toBe(eventsBefore);
    expect((await repo.findArtifacts(run.id)).map((entry) => entry.key)).toEqual(["document_version"]);
    expect((await repo.findSteps(run.id))[0]).toMatchObject({ status: "running", attemptCount: 2 });
    expect((await repo.findRunById(run.id))!.status).toBe("running");

    await orch.handleCompleted({
      run_id: String(run.id),
      step_id: String(stepId),
      step_no: 1,
      attempt_no: 2,
      artifacts: [ir],
    });
    expect((await repo.findSteps(run.id)).map((step) => step.status)).toEqual([
      "succeeded",
      "running",
      "pending",
    ]);
    expect(await repo.findAttempts(stepId)).toMatchObject([
      { attemptNo: 1, status: "failed", error: "boom" },
      { attemptNo: 2, status: "succeeded" },
    ]);
    expect((await repo.findArtifacts(run.id)).map((entry) => entry.key)).toEqual([
      "document_version",
      "ir",
    ]);
  });

  it("recovers expired leases once, clears the step lease and allows retry", async () => {
    const ids = await createVersion("lease-expiry.txt");
    const run = await orch.start(startInput(ids, "initial"));
    const steps = await repo.findSteps(run.id);
    const stepId = steps[0]!.id;
    expect(await orch.recoverExpiredAttempts()).toBe(0);
    await sql`
      update pipeline_step_attempts set lease_expires_at = now() - interval '1 minute'
      where step_id = ${stepId} and attempt_no = 1
    `.execute(db);

    expect(await orch.recoverExpiredAttempts()).toBe(1);
    expect(await repo.findAttempts(stepId)).toMatchObject([
      { attemptNo: 1, status: "timed_out", error: "lease_expired" },
    ]);
    const failedStep = (await repo.findSteps(run.id))[0]!;
    expect(failedStep).toMatchObject({ status: "failed", error: "lease_expired" });
    expect(failedStep.leaseExpiresAt).toBeNull();
    expect((await repo.findRunById(run.id))!).toMatchObject({ status: "failed", error: "lease_expired" });
    expect(await eventCount(run.id, "pipeline.step.failed")).toBe(1);
    expect(await eventCount(run.id, "pipeline.run.failed")).toBe(1);

    expect(await orch.recoverExpiredAttempts()).toBe(0);
    expect(await eventCount(run.id, "pipeline.step.failed")).toBe(1);
    expect(await eventCount(run.id, "pipeline.run.failed")).toBe(1);

    const retried = await orch.retryStep(run.publicId, namespaceId);
    expect(retried.status).toBe("running");
    expect(await repo.findAttempts(stepId)).toMatchObject([
      { attemptNo: 1, status: "timed_out" },
      { attemptNo: 2, status: "running" },
    ]);
    expect((await repo.findSteps(run.id))[0]!.leaseExpiresAt).toBeInstanceOf(Date);
  });

  it("profile changes never rewrite a historical run's plan snapshot", async () => {
    const ids = await createVersion("snapshot-history.txt");
    const run = await orch.start(startInput(ids, "initial"));
    const snapshotBefore = run.planSnapshot;
    const stepsBefore = (await repo.findSteps(run.id)).map((step) => ({
      stepNo: step.stepNo,
      plugin: step.plugin,
      pluginVersion: step.pluginVersion,
      config: step.config,
      configHash: step.configHash,
    }));
    const profile = (await repo.findDefaultProfile(namespaceId, "text"))!;
    expect(run.profileVersion).toBe(profile.version);

    const profiles = new ProfileService({ db, repository: repo, catalog: catalog() });
    const changed = [
      { kind: "parser" as const, plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
      { kind: "index" as const, plugin: "passage.index@1.0.0", config: { chunkerVersion: "v3" } },
      { kind: "publisher" as const, plugin: "passage.publish@1.0.0", config: {} },
    ];
    const nextVersion = await profiles.createVersion({
      orgId,
      namespaceId,
      actorId: 1,
      publicId: profile.publicId,
      stages: changed,
    });
    expect(nextVersion.version).toBe(profile.version + 1);
    await profiles.activate({ orgId, namespaceId, publicId: nextVersion.publicId });

    // The historical run keeps its snapshot, steps and detail contract.
    const historical = (await repo.findRunById(run.id))!;
    expect(historical.planSnapshot).toEqual(snapshotBefore);
    expect(historical.profileVersion).toBe(profile.version);
    expect(
      (await repo.findSteps(run.id)).map((step) => ({
        stepNo: step.stepNo,
        plugin: step.plugin,
        pluginVersion: step.pluginVersion,
        config: step.config,
        configHash: step.configHash,
      })),
    ).toEqual(stepsBefore);
    const detail = await repo.findRunDetail(namespaceId, run.publicId);
    expect(detail!.run.planSnapshot).toEqual(snapshotBefore);
    expect(detail!.run.profileVersion).toBe(profile.version);

    // A new run picks up the activated version; the old snapshot stays frozen.
    const fresh = await orch.start(startInput(ids, "reparse", "after-profile-change"));
    expect(fresh.profileVersion).toBe(nextVersion.version);
    const freshSnapshot = fresh.planSnapshot as {
      stages: Array<{ config: Record<string, unknown> }>;
    };
    expect(freshSnapshot.stages[0]!.config).toEqual({ chain: ["plaintext"] });
    expect(freshSnapshot.stages[1]!.config).toEqual({ chunkerVersion: "v3" });
    expect((await repo.findRunById(run.id))!.planSnapshot).toEqual(snapshotBefore);
  });
});
