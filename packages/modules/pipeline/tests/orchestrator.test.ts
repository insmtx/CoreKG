import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ARTIFACTS, type EventEnvelope } from "@corekg/contracts";
import {
  ConsumerRegistry,
  createPluginCatalog,
  createPluginRegistry,
  type ArtifactContract,
  type Db,
  type OutboxWriter,
  type PluginCatalog,
  type StepArtifact,
} from "@corekg/framework";
import { registerPipelineDispatcher } from "../src/application/dispatcher.js";
import { PipelineOrchestrator, builtInDefaultStages } from "../src/application/orchestrator.js";
import type {
  DocumentVersionPort,
  PipelineRepository,
  Trx,
} from "../src/application/ports.js";
import { validateProfileStages, type ProcessingProfile, type StageSpec } from "../src/domain/profile.js";
import type { PipelineRun, PipelineStep, RunStatus, StepAttempt } from "../src/domain/run.js";

class FakeOutbox implements OutboxWriter {
  readonly events: EventEnvelope[] = [];
  async append(_trx: Trx, event: EventEnvelope): Promise<void> {
    this.events.push(event);
  }
}

function catalog(): PluginCatalog {
  const manifest = (
    key: string,
    kinds: ("parser" | "index" | "publisher")[],
    supports: Array<"text" | "excel">,
    schema: z.ZodType,
    inputs: ArtifactContract[],
    outputs: ArtifactContract[],
  ) => ({
    key,
    version: "1.0.0",
    kinds,
    configSchema: schema,
    inputs,
    outputs,
    supports,
    stage: true,
  });
  return createPluginCatalog([
    manifest(
      "parser-router",
      ["parser"],
      ["text", "excel"],
      z.strictObject({
        chain: z.array(z.enum(["mineru", "plaintext", "excel", "docx", "pptx", "html"])).min(1),
      }),
      [ARTIFACTS.documentVersion],
      [ARTIFACTS.ir],
    ),
    manifest(
      "passage.index",
      ["index"],
      ["text"],
      z.strictObject({ chunkerVersion: z.string().min(1) }),
      [ARTIFACTS.ir],
      [ARTIFACTS.passages],
    ),
    manifest(
      "passage.publish",
      ["publisher"],
      ["text"],
      z.strictObject({}),
      [ARTIFACTS.documentVersion, ARTIFACTS.passages],
      [ARTIFACTS.publishedVersion],
    ),
    manifest(
      "excel.publish",
      ["publisher"],
      ["excel"],
      z.strictObject({}),
      [ARTIFACTS.documentVersion, ARTIFACTS.ir],
      [ARTIFACTS.publishedVersion],
    ),
  ]);
}

interface LedgerEntry {
  runId: number;
  stepId: number | null;
  artifact: StepArtifact;
  committed: boolean;
}

function makeRepo(initialSteps: PipelineStep[] = []) {
  let profile: ProcessingProfile | undefined;
  const runs: PipelineRun[] = [];
  const ledger: LedgerEntry[] = [];
  const attempts: StepAttempt[] = [];
  const createRunInputs: Array<Parameters<PipelineRepository["createRun"]>[1]> = [];
  let steps: PipelineStep[] = initialSteps;
  let generation = 0;
  let nextRunId = 1;
  let nextAttemptId = 1;
  const leaseOf = () => new Date(Date.now() + 5 * 60 * 1000);
  const stepOf = (stepId: number) => steps.find((item) => item.id === stepId);
  const attemptOf = (stepId: number, attemptNo: number) =>
    attempts.find((item) => item.stepId === stepId && item.attemptNo === attemptNo);
  const repo: PipelineRepository = {
    insertProfile: async (_trx, input) => {
      profile = {
        id: 1,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        name: input.name,
        version: input.version,
        purpose: input.purpose,
        contentKind: input.contentKind,
        stages: input.stages,
        isDefault: input.isDefault,
      };
      return profile;
    },
    findDefaultProfile: async () => profile,
    findProfileByPublicId: async () => profile,
    listProfiles: async () => (profile === undefined ? [] : [profile]),
    nextProfileVersion: async () => 1,
    setDefault: async () => {},
    lockVersionForStart: async () => ({
      orgId: 1,
      namespaceId: 2,
      documentId: 3,
      generation,
      contentKind: "text",
    }),
    bumpGeneration: async () => {
      generation += 1;
      return generation;
    },
    cancelRunningRuns: async (_trx, versionId, reason) => {
      let canceled = 0;
      for (const run of runs) {
        if (run.documentVersionId === versionId && run.status === "running") {
          run.status = "canceled";
          run.error = reason;
          canceled += 1;
        }
      }
      return canceled;
    },
    createRun: async (_trx, input) => {
      const existing = runs.find(
        (run) =>
          run.documentVersionId === input.documentVersionId &&
          run.idempotencyKey === input.idempotencyKey,
      );
      if (existing !== undefined) return existing;
      createRunInputs.push(input);
      const run: PipelineRun = {
        id: nextRunId++,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        documentId: input.documentId,
        documentVersionId: input.documentVersionId,
        profileId: input.profileId,
        profileVersion: input.profileVersion,
        status: "running",
        currentStep: 0,
        error: "",
        origin: input.origin,
        idempotencyKey: input.idempotencyKey,
        fenceToken: input.fenceToken,
        planSnapshot: input.planSnapshot,
      };
      runs.push(run);
      return run;
    },
    createSteps: async (_trx, runId, stages: StageSpec[]) => {
      steps = stages.map((stage, index) => ({
        id: index + 10,
        runId,
        stepNo: index + 1,
        kind: stage.kind,
        plugin: stage.plugin.split("@")[0]!,
        pluginVersion: stage.plugin.split("@")[1]!,
        config: stage.config,
        configHash: stage.configHash ?? "",
        status: "pending" as const,
        attemptCount: 0,
      }));
      return steps;
    },
    findRunByPublicId: async (namespaceId, publicId) =>
      runs.find((run) => run.namespaceId === namespaceId && run.publicId === publicId),
    findRunDetail: async () => undefined,
    listRuns: async () => ({ items: [], total: 0 }),
    findRunByIdempotencyKey: async (versionId, key) =>
      runs.find(
        (run) => run.documentVersionId === versionId && run.idempotencyKey === key,
      ),
    findRunById: async (runId) => runs.find((run) => run.id === runId) ?? runs[0],
    findSteps: async () => steps,
    insertArtifacts: async (_trx, runId, stepId, artifacts) => {
      for (const artifact of artifacts) {
        ledger.push({ runId, stepId, artifact, committed: false });
      }
    },
    // Mirrors PG: pool reads only see committed rows; trx reads see uncommitted inserts.
    findArtifacts: async (runId, trx) =>
      ledger
        .filter((entry) => entry.runId === runId && (trx !== undefined || entry.committed))
        .map((entry) => entry.artifact),
    updateStepInput: async (_trx, stepId, input) => {
      const step = steps.find((item) => item.id === stepId);
      if (step !== undefined) step.input = input;
    },
    markStepRunning: async (_trx, stepId) => {
      const step = steps.find((item) => item.id === stepId);
      if (step !== undefined) step.status = "running";
    },
    markStepCompleted: async (_trx, stepId, output) => {
      const step = steps.find((item) => item.id === stepId);
      if (step === undefined || (step.status !== "pending" && step.status !== "running")) {
        return false;
      }
      step.status = "succeeded";
      step.output = output;
      return true;
    },
    markStepFailed: async (_trx, stepId, error, attemptNo) => {
      const step = steps.find((item) => item.id === stepId);
      if (step === undefined || (step.status !== "pending" && step.status !== "running")) {
        return false;
      }
      if (attemptNo !== undefined && (step.attemptCount ?? 0) !== attemptNo) {
        return false;
      }
      step.status = "failed";
      step.error = error;
      return true;
    },
    markStepBlocked: async () => false,
    finishRun: async (_trx, runId, status: RunStatus, error) => {
      const run = runs.find((item) => item.id === runId);
      if (run === undefined || run.status !== "running") return false;
      run.status = status;
      run.error = error;
      return true;
    },
    createAttempt: async (_trx, { stepId, attemptNo }) => {
      const lease = leaseOf();
      const existing = attemptOf(stepId, attemptNo);
      if (existing !== undefined) {
        if (existing.status === "running") existing.leaseExpiresAt = lease;
      } else {
        attempts.push({
          id: nextAttemptId++,
          stepId,
          attemptNo,
          status: "running",
          error: "",
          startedAt: new Date(),
          finishedAt: null,
          leaseExpiresAt: lease,
        });
      }
      const step = stepOf(stepId);
      if (step !== undefined) step.leaseExpiresAt = lease;
    },
    completeAttempt: async (_trx, { stepId, attemptNo, status, error }) => {
      const attempt = attemptOf(stepId, attemptNo);
      if (attempt === undefined || attempt.status !== "running") return;
      attempt.status = status;
      attempt.error = error ?? "";
      attempt.finishedAt = new Date();
      const step = stepOf(stepId);
      if (step !== undefined) step.leaseExpiresAt = null;
    },
    findAttempts: async (stepId) =>
      attempts
        .filter((attempt) => attempt.stepId === stepId)
        .sort((left, right) => left.attemptNo - right.attemptNo),
    incrementAttemptCount: async (_trx, stepId) => {
      const step = stepOf(stepId);
      if (step === undefined) throw new Error(`pipeline step ${stepId} not found`);
      step.attemptCount = (step.attemptCount ?? 0) + 1;
      return step.attemptCount;
    },
    resetStepForRetry: async (_trx, stepId) => {
      const step = stepOf(stepId);
      if (step === undefined || step.status !== "failed") return false;
      step.status = "pending";
      step.error = "";
      step.finishedAt = null;
      step.leaseExpiresAt = null;
      return true;
    },
    findExpiredAttempts: async (now, limit) => {
      const expired: Array<{ stepId: number; runId: number; attemptNo: number }> = [];
      for (const attempt of attempts) {
        if (
          attempt.status !== "running" ||
          attempt.leaseExpiresAt === null ||
          attempt.leaseExpiresAt >= now
        ) {
          continue;
        }
        const step = stepOf(attempt.stepId);
        if (step === undefined || step.status !== "running") continue;
        const run = runs.find((item) => item.id === (step.runId ?? 1));
        if (run === undefined || run.status !== "running") continue;
        expired.push({ stepId: attempt.stepId, runId: run.id, attemptNo: attempt.attemptNo });
        if (expired.length >= limit) break;
      }
      return expired;
    },
    expireAttempt: async (_trx, stepId, attemptNo, error) => {
      const attempt = attemptOf(stepId, attemptNo);
      if (attempt === undefined || attempt.status !== "running") return false;
      attempt.status = "timed_out";
      attempt.error = error ?? "lease_expired";
      attempt.finishedAt = new Date();
      const step = stepOf(stepId);
      if (step !== undefined) step.leaseExpiresAt = null;
      return true;
    },
    findRunByIdForUpdate: async (_trx, runId) => runs.find((run) => run.id === runId),
    resumeRunForRetry: async (_trx, runId, stepNo) => {
      const run = runs.find((item) => item.id === runId);
      if (run === undefined || run.status !== "failed") return false;
      run.status = "running";
      run.error = "";
      run.finishedAt = null;
      run.currentStep = stepNo;
      return true;
    },
  };
  // Commits the ledger when the transaction body succeeds, like PG commit visibility.
  const db = {
    transaction: () => ({
      execute: async <T>(fn: (trx: Trx) => Promise<T>) => {
        const result = await fn({} as Trx);
        for (const entry of ledger) entry.committed = true;
        return result;
      },
    }),
  } as unknown as Db;
  return {
    repo,
    db,
    runs,
    ledger,
    attempts,
    stepsOf: () => steps,
    profileOf: () => profile,
    createRunInputs,
    generationOf: () => generation,
  };
}

const documentVersions: DocumentVersionPort = {
  setProfileVersion: async () => {},
  resetForReparse: async () => {},
  findVersionContext: async () => undefined,
};

const startInput = {
  origin: "initial" as const,
  orgId: 1,
  namespaceId: 2,
  documentId: 3,
  versionId: 4,
  mimeType: "text/plain",
  fileName: "a.txt",
  contentKind: "text" as const,
};

const irArtifact = (value: unknown = { ir_uri: "file:///ir.json" }): StepArtifact => ({
  key: "ir",
  type: ARTIFACTS.ir.type,
  schema_version: "1.0",
  cardinality: "one",
  value,
});

function snapshotOf(
  stages: Array<{
    stepNo: number;
    plugin: string;
    inputs?: ArtifactContract[];
    outputs?: ArtifactContract[];
  }>,
): unknown {
  return {
    profile: {
      id: 1,
      public_id: "pf",
      name: "default",
      version: 1,
      purpose: "document_ingestion",
      content_kind: "text",
    },
    stages: stages.map((stage) => ({
      step_no: stage.stepNo,
      kind: "parser",
      plugin: stage.plugin,
      config: {},
      config_hash: "",
      contract: { inputs: stage.inputs ?? [], outputs: stage.outputs ?? [] },
    })),
  };
}

function manualRun(planSnapshot: unknown): PipelineRun {
  return {
    id: 1,
    publicId: "run",
    orgId: 1,
    namespaceId: 2,
    documentId: 3,
    documentVersionId: 4,
    profileId: 1,
    profileVersion: 1,
    status: "running",
    currentStep: 1,
    error: "",
    origin: "initial",
    idempotencyKey: "initial",
    fenceToken: 1,
    planSnapshot,
  };
}

const singleParserSnapshot = snapshotOf([
  { stepNo: 1, plugin: "p@1", outputs: [ARTIFACTS.ir] },
]);

function parserStep(id: number, stepNo: number, status: PipelineStep["status"] = "running"): PipelineStep {
  return {
    id,
    runId: 1,
    stepNo,
    kind: "parser",
    plugin: "p",
    pluginVersion: "1",
    config: {},
    status,
    attemptCount: status === "pending" ? 0 : 1,
  };
}

function runningAttempt(stepId: number, attemptNo = 1): StepAttempt {
  return {
    id: attemptNo,
    stepId,
    attemptNo,
    status: "running",
    error: "",
    startedAt: new Date(),
    finishedAt: null,
    leaseExpiresAt: new Date(Date.now() + 5 * 60 * 1000),
  };
}

const passagesArtifact = (value: unknown = { passage_count: 1 }): StepArtifact => ({
  key: "passages",
  type: ARTIFACTS.passages.type,
  schema_version: "1.0",
  cardinality: "one",
  value,
});

const publishedArtifact = (value: unknown = { document_version_id: "4" }): StepArtifact => ({
  key: "published_version",
  type: ARTIFACTS.publishedVersion.type,
  schema_version: "1.0",
  cardinality: "one",
  value,
});

function orchestratorOf(
  state: ReturnType<typeof makeRepo>,
  outbox: FakeOutbox,
  externalOperations: { listUnknown: () => Promise<unknown[]> } = {
    listUnknown: async () => [],
  },
) {
  return new PipelineOrchestrator({
    db: state.db,
    repository: state.repo,
    outbox,
    catalog: catalog(),
    documentVersions,
    externalOperations,
  });
}

describe("PipelineOrchestrator", () => {
  it("starts a run, emits started+requested, and is idempotent", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const resets: number[] = [];
    const orch = new PipelineOrchestrator({
      db: state.db,
      repository: state.repo,
      outbox,
      catalog: catalog(),
      documentVersions: {
        ...documentVersions,
        resetForReparse: async (_trx, versionId) => {
          resets.push(versionId);
        },
      },
    });
    const first = await orch.start(startInput);
    const second = await orch.start(startInput);
    expect(resets).toEqual([]);
    expect(second.id).toBe(first.id);
    expect(state.runs).toHaveLength(1);
    expect(outbox.events.map((event) => event.event_type)).toEqual([
      "pipeline.run.started",
      "pipeline.step.requested",
    ]);
    const requested = outbox.events[1]!;
    expect(requested.aggregate_type).toBe("pipeline_step");
    expect(requested.aggregate_id).toBe("10");
    expect(requested.payload).toMatchObject({
      plugin: "parser-router",
      step_no: 1,
      attempt_no: 1,
    });
    expect(state.stepsOf().every((step) => step.configHash?.length === 64 || step.configHash === "")).toBe(true);
    expect(state.profileOf()?.isDefault).toBe(true);
    expect(state.profileOf()?.purpose).toBe("document_ingestion");
    const runInput = state.createRunInputs[0]!;
    expect(runInput).toMatchObject({ origin: "initial", idempotencyKey: "initial", fenceToken: 1 });
    const snapshot = runInput.planSnapshot as {
      profile: Record<string, unknown>;
      stages: Array<Record<string, unknown>>;
    };
    expect(snapshot.profile).toMatchObject({
      name: "default",
      version: 1,
      purpose: "document_ingestion",
      content_kind: "text",
    });
    expect(snapshot.stages.map((stage) => stage.plugin)).toEqual([
      "parser-router@1.0.0",
      "passage.index@1.0.0",
      "passage.publish@1.0.0",
    ]);
    expect(snapshot.stages[0]).toMatchObject({
      step_no: 1,
      kind: "parser",
      contract: { outputs: [{ key: "ir" }] },
    });
    expect(typeof snapshot.stages[0]!.config_hash).toBe("string");
  });

  it("persists the initial document_version artifact and canonical first inputs", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    await orch.start(startInput);
    expect(state.ledger).toHaveLength(1);
    expect(state.ledger[0]!.stepId).toBeNull();
    expect(state.ledger[0]!.artifact).toEqual({
      key: "document_version",
      type: "corekg.document.version",
      schema_version: "1.0",
      cardinality: "one",
      value: { document_version_id: "4", document_id: "3", content_kind: "text", actor_id: 0 },
    });
    const first = state.stepsOf()[0]!;
    expect(first.input).toEqual({ document_version: state.ledger[0]!.artifact });
    const requested = outbox.events.find((event) => event.event_type === "pipeline.step.requested")!;
    expect(requested.payload).toMatchObject({
      attempt_no: 1,
      inputs: { document_version: state.ledger[0]!.artifact },
    });
  });

  it("is idempotent per key and supersedes older runs on a new key", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const resets: number[] = [];
    const orch = new PipelineOrchestrator({
      db: state.db,
      repository: state.repo,
      outbox,
      catalog: catalog(),
      documentVersions: {
        ...documentVersions,
        resetForReparse: async (_trx, versionId) => {
          resets.push(versionId);
        },
      },
    });
    const first = await orch.start({ ...startInput, origin: "reparse", idempotencyKey: "k1" });
    expect(resets).toEqual([4]);
    const same = await orch.start({ ...startInput, origin: "reparse", idempotencyKey: "k1" });
    expect(same.id).toBe(first.id);
    expect(resets).toEqual([4]);
    expect(state.runs).toHaveLength(1);
    expect(state.generationOf()).toBe(1);

    const second = await orch.start({ ...startInput, origin: "reparse", idempotencyKey: "k2" });
    expect(second.id).not.toBe(first.id);
    expect(resets).toEqual([4, 4]);
    expect(state.generationOf()).toBe(2);
    expect(state.runs.map((run) => [run.id, run.status, run.error])).toEqual([
      [first.id, "canceled", `superseded_by:${second.publicId}`],
      [second.id, "running", ""],
    ]);
    expect(
      state.createRunInputs.map((input) => [input.origin, input.idempotencyKey, input.fenceToken]),
    ).toEqual([
      ["reparse", "k1", 1],
      ["reparse", "k2", 2],
    ]);
    expect(outbox.events.map((event) => event.event_type)).toEqual([
      "pipeline.run.started",
      "pipeline.step.requested",
      "pipeline.run.started",
      "pipeline.step.requested",
    ]);
  });

  it("uses parser -> excel.publish for the built-in excel default stages", () => {
    expect(builtInDefaultStages("excel").map((stage) => stage.plugin)).toEqual([
      "parser-router@1.0.0",
      "excel.publish@1.0.0",
    ]);
    expect(builtInDefaultStages("text").map((stage) => stage.plugin)).toEqual([
      "parser-router@1.0.0",
      "passage.index@1.0.0",
      "passage.publish@1.0.0",
    ]);
    expect(() =>
      validateProfileStages(
        {
          purpose: "document_ingestion",
          contentKind: "excel",
          stages: builtInDefaultStages("excel"),
        },
        catalog(),
      ),
    ).not.toThrow();
  });

  it("emits next requested with resolved artifact inputs after completed", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    await orch.start(startInput);
    outbox.events.length = 0;
    const ir = irArtifact();
    await orch.handleCompleted({ run_id: "1", step_id: "10", step_no: 1, artifacts: [ir] });
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.step.requested"]);
    expect(outbox.events[0]!.payload).toMatchObject({
      step_no: 2,
      plugin: "passage.index",
      attempt_no: 1,
      inputs: { ir },
    });
    expect(state.stepsOf()[1]!.input).toEqual({ ir });
    expect(state.ledger.map((entry) => [entry.stepId, entry.artifact.key])).toEqual([
      [null, "document_version"],
      [10, "ir"],
    ]);
  });

  it("reads the ledger on the transaction so same-trx artifacts resolve for the next step", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    await orch.start(startInput);
    outbox.events.length = 0;
    const fullLedger = state.repo.findArtifacts.bind(state.repo);
    const reads: boolean[] = [];
    state.repo.findArtifacts = async (runId, trx) => {
      reads.push(trx !== undefined);
      // Pool reads never see this run's ledger: without trx both read sites break.
      return trx === undefined ? [] : fullLedger(runId, trx);
    };
    const ir = irArtifact();
    await orch.handleCompleted({ run_id: "1", step_id: "10", step_no: 1, artifacts: [ir] });
    expect(reads).toEqual([true, true]);
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.step.requested"]);
    expect(outbox.events[0]!.payload).toMatchObject({ step_no: 2, inputs: { ir } });
    expect(state.stepsOf()[1]!.input).toEqual({ ir });
  });

  it("finishes run when last step completes and ignores repeats", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([parserStep(11, 1)]);
    state.runs.push(manualRun(singleParserSnapshot));
    state.attempts.push(runningAttempt(11));
    const orch = orchestratorOf(state, outbox);
    const ir = irArtifact();
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 1, attempt_no: 1, artifacts: [ir] });
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.run.completed"]);
    expect(state.stepsOf()[0]!.output).toEqual({ ir });
    expect(state.ledger.map((entry) => [entry.stepId, entry.artifact.key])).toEqual([[11, "ir"]]);
    expect(state.attempts[0]!.status).toBe("succeeded");
    expect(state.attempts[0]!.finishedAt).toBeInstanceOf(Date);
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 1, attempt_no: 1, artifacts: [ir] });
    expect(outbox.events).toHaveLength(1);
    expect(state.ledger).toHaveLength(1);
    expect(state.attempts).toHaveLength(1);
  });

  it("fails step and run when required outputs are missing", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([parserStep(11, 1)]);
    state.runs.push(manualRun(singleParserSnapshot));
    const orch = orchestratorOf(state, outbox);
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 1, artifacts: [] });
    expect(state.stepsOf()[0]!.status).toBe("failed");
    expect(state.stepsOf()[0]!.error).toMatch(/artifact_contract_violation: missing required output ir/);
    expect(state.runs[0]!.status).toBe("failed");
    expect(outbox.events.map((event) => event.event_type)).toEqual([
      "pipeline.step.failed",
      "pipeline.run.failed",
    ]);
    expect(outbox.events[0]!.payload).toMatchObject({
      step_id: "11",
      attempt_no: 1,
      retryable: false,
      artifacts: [],
    });
    expect(state.ledger).toEqual([]);
  });

  it("fails on undeclared, duplicated or mismatched artifacts", async () => {
    const cases: Array<{ artifacts: unknown; error: RegExp }> = [
      {
        artifacts: [irArtifact(), { ...irArtifact(), key: "extra" }],
        error: /artifact_contract_violation: undeclared output extra/,
      },
      {
        artifacts: [irArtifact(), irArtifact()],
        error: /artifact_contract_violation: duplicate artifact key ir/,
      },
      {
        artifacts: [{ ...irArtifact(), schema_version: "2.0" }],
        error: /artifact_contract_violation: schema_version mismatch for ir/,
      },
      {
        artifacts: [{ key: "ir" }],
        error: /artifact_contract_violation: invalid artifact structure/,
      },
      {
        artifacts: "not-an-array",
        error: /artifact_contract_violation: artifacts must be an array/,
      },
    ];
    for (const testCase of cases) {
      const outbox = new FakeOutbox();
      const state = makeRepo([parserStep(11, 1)]);
      state.runs.push(manualRun(singleParserSnapshot));
      const orch = orchestratorOf(state, outbox);
      await orch.handleCompleted({
        run_id: "1",
        step_id: "11",
        step_no: 1,
        artifacts: testCase.artifacts,
      });
      expect(state.stepsOf()[0]!.status).toBe("failed");
      expect(state.stepsOf()[0]!.error).toMatch(testCase.error);
      expect(state.runs[0]!.status).toBe("failed");
      expect(outbox.events.map((event) => event.event_type)).toEqual([
        "pipeline.step.failed",
        "pipeline.run.failed",
      ]);
    }
  });

  it("fails when the plan snapshot is invalid or missing the step contract", async () => {
    for (const snapshot of [{}, snapshotOf([{ stepNo: 9, plugin: "other@1", outputs: [ARTIFACTS.ir] }])]) {
      const outbox = new FakeOutbox();
      const state = makeRepo([parserStep(11, 1)]);
      state.runs.push(manualRun(snapshot));
      const orch = orchestratorOf(state, outbox);
      await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 1, artifacts: [irArtifact()] });
      expect(state.stepsOf()[0]!.status).toBe("failed");
      expect(state.stepsOf()[0]!.error).toMatch(/artifact_contract_violation: plan snapshot/);
      expect(state.runs[0]!.status).toBe("failed");
    }
  });

  it("rejects artifact keys already persisted in the run ledger", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([parserStep(11, 1), parserStep(12, 2, "pending")]);
    state.runs.push(
      manualRun(
        snapshotOf([
          { stepNo: 1, plugin: "p@1", outputs: [ARTIFACTS.ir] },
          { stepNo: 2, plugin: "p@1", outputs: [ARTIFACTS.ir] },
        ]),
      ),
    );
    const orch = orchestratorOf(state, outbox);
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 1, artifacts: [irArtifact()] });
    outbox.events.length = 0;
    await orch.handleCompleted({ run_id: "1", step_id: "12", step_no: 2, artifacts: [irArtifact()] });
    expect(state.stepsOf()[1]!.status).toBe("failed");
    expect(state.stepsOf()[1]!.error).toMatch(
      /artifact_contract_violation: artifact key already produced: ir/,
    );
    expect(state.runs[0]!.status).toBe("failed");
    expect(outbox.events.map((event) => event.event_type)).toEqual([
      "pipeline.step.failed",
      "pipeline.run.failed",
    ]);
  });

  it("fails the next step when its required inputs cannot be resolved", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([parserStep(11, 1), parserStep(12, 2, "pending")]);
    state.runs.push(
      manualRun(
        snapshotOf([
          { stepNo: 1, plugin: "p@1", outputs: [ARTIFACTS.ir] },
          { stepNo: 2, plugin: "p@1", inputs: [ARTIFACTS.passages], outputs: [ARTIFACTS.passages] },
        ]),
      ),
    );
    const orch = orchestratorOf(state, outbox);
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 1, artifacts: [irArtifact()] });
    expect(state.stepsOf()[0]!.status).toBe("succeeded");
    expect(state.stepsOf()[1]!.status).toBe("failed");
    expect(state.stepsOf()[1]!.error).toMatch(
      /artifact_contract_violation: missing required input passages/,
    );
    expect(state.runs[0]!.status).toBe("failed");
    expect(outbox.events.map((event) => event.event_type)).toEqual([
      "pipeline.step.failed",
      "pipeline.run.failed",
    ]);
    expect(outbox.events[0]!.payload).toMatchObject({ step_id: "12", step_no: 2, attempt_no: 1 });
  });

  it("ignores completions with mismatched step_no or attempt_no", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([parserStep(11, 1)]);
    state.runs.push(manualRun(singleParserSnapshot));
    const orch = orchestratorOf(state, outbox);
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 2, artifacts: [irArtifact()] });
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 1, attempt_no: 2, artifacts: [irArtifact()] });
    expect(outbox.events).toEqual([]);
    expect(state.stepsOf()[0]!.status).toBe("running");
    expect(state.runs[0]!.status).toBe("running");
  });

  it("fails run on step failed and ignores later failures", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([parserStep(11, 1)]);
    state.runs.push(manualRun(singleParserSnapshot));
    const orch = orchestratorOf(state, outbox);
    await orch.handleFailed({
      run_id: "1",
      step_id: "11",
      step_no: 1,
      attempt_no: 1,
      error: "boom",
    });
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.run.failed"]);
    expect(state.runs[0]!.status).toBe("failed");
    await orch.handleFailed({
      run_id: "1",
      step_id: "11",
      step_no: 1,
      attempt_no: 1,
      error: "again",
    });
    expect(outbox.events).toHaveLength(1);
  });

  it("ignores failures with mismatched attempt_no", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([parserStep(11, 1)]);
    state.runs.push(manualRun(singleParserSnapshot));
    const orch = orchestratorOf(state, outbox);
    await orch.handleFailed({ run_id: "1", step_id: "11", step_no: 1, attempt_no: 3, error: "boom" });
    expect(outbox.events).toEqual([]);
    expect(state.stepsOf()[0]!.status).toBe("running");
    expect(state.runs[0]!.status).toBe("running");
  });

  it("finishes the run when the step was already marked failed by the dispatcher", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([parserStep(11, 1, "failed")]);
    state.stepsOf()[0]!.error = "handler_unavailable:x@1";
    state.runs.push(manualRun(singleParserSnapshot));
    const orch = orchestratorOf(state, outbox);
    await orch.handleFailed({
      run_id: "1",
      step_id: "11",
      step_no: 1,
      attempt_no: 1,
      error: "handler_unavailable:x@1",
    });
    expect(state.runs[0]!.status).toBe("failed");
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.run.failed"]);
  });

  it("ignores completed events for pending or non-running steps", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([parserStep(10, 1), parserStep(11, 2, "pending")]);
    state.runs.push(manualRun(singleParserSnapshot));
    const orch = orchestratorOf(state, outbox);
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 2, artifacts: [irArtifact()] });
    expect(outbox.events).toEqual([]);
    expect(state.stepsOf()[1]!.status).toBe("pending");
  });

  it("ignores a duplicate completed for an already advanced attempt without duplicating artifacts", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    await orch.start(startInput);
    outbox.events.length = 0;
    const ir = irArtifact();
    await orch.handleCompleted({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, artifacts: [ir] });
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.step.requested"]);
    expect(state.attempts[0]!.status).toBe("succeeded");
    const ledgerSize = state.ledger.length;
    await orch.handleCompleted({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, artifacts: [ir] });
    expect(outbox.events).toHaveLength(1);
    expect(state.ledger).toHaveLength(ledgerSize);
    expect(state.attempts).toHaveLength(2);
    expect(state.stepsOf()[1]!.status).toBe("running");
  });

  it("retryStep reuses the run with attempt 2, keeps history and preserved inputs, then completes", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    const run = await orch.start(startInput);
    const firstInputs = state.stepsOf()[0]!.input;
    await orch.handleFailed({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, error: "boom" });
    expect(state.runs[0]!.status).toBe("failed");
    expect(state.attempts[0]!.status).toBe("failed");
    outbox.events.length = 0;

    const retried = await orch.retryStep(run.publicId, 2);
    expect(retried.id).toBe(run.id);
    expect(retried.status).toBe("running");
    expect(state.runs).toHaveLength(1);
    expect(state.runs[0]!.currentStep).toBe(1);
    expect(state.stepsOf()[0]!.status).toBe("running");
    expect(state.stepsOf()[0]!.attemptCount).toBe(2);
    expect(await state.repo.findAttempts(10)).toMatchObject([
      { attemptNo: 1, status: "failed", error: "boom" },
      { attemptNo: 2, status: "running" },
    ]);
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.step.requested"]);
    expect(outbox.events[0]!.payload).toMatchObject({
      step_id: "10",
      step_no: 1,
      attempt_no: 2,
      inputs: firstInputs,
    });

    await orch.handleCompleted({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 2, artifacts: [irArtifact()] });
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 2, attempt_no: 1, artifacts: [passagesArtifact()] });
    await orch.handleCompleted({ run_id: "1", step_id: "12", step_no: 3, attempt_no: 1, artifacts: [publishedArtifact()] });
    expect(state.runs[0]!.status).toBe("succeeded");
    expect(outbox.events.map((event) => event.event_type)).toEqual([
      "pipeline.step.requested",
      "pipeline.step.requested",
      "pipeline.step.requested",
      "pipeline.run.completed",
    ]);
    expect(await state.repo.findAttempts(10)).toMatchObject([
      { attemptNo: 1, status: "failed", error: "boom" },
      { attemptNo: 2, status: "succeeded" },
    ]);
    expect(state.ledger.map((entry) => entry.artifact.key)).toEqual([
      "document_version",
      "ir",
      "passages",
      "published_version",
    ]);
  });

  it("ignores stale attempt events after a retry created a newer attempt", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    const run = await orch.start(startInput);
    await orch.handleFailed({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, error: "boom" });
    await orch.retryStep(run.publicId, 2);
    outbox.events.length = 0;
    await orch.handleCompleted({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, artifacts: [irArtifact()] });
    await orch.handleFailed({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, error: "late" });
    expect(outbox.events).toEqual([]);
    expect(state.stepsOf()[0]!.status).toBe("running");
    expect(state.runs[0]!.status).toBe("running");
    expect(state.ledger).toHaveLength(1);
    await orch.handleCompleted({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 2, artifacts: [irArtifact()] });
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.step.requested"]);
    expect(outbox.events[0]!.payload).toMatchObject({ step_no: 2, attempt_no: 1 });
  });

  it("retryStep rejects unknown, non-failed or input-less runs", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    const run = await orch.start(startInput);
    await expect(orch.retryStep("nope", 2)).rejects.toMatchObject({
      code: "run_not_found",
      status: 404,
    });
    await expect(orch.retryStep(run.publicId, 2)).rejects.toMatchObject({
      code: "run_not_retryable",
      status: 409,
    });

    const succeeded = makeRepo([parserStep(11, 1, "succeeded")]);
    succeeded.runs.push({ ...manualRun(singleParserSnapshot), status: "succeeded" });
    await expect(orchestratorOf(succeeded, outbox).retryStep("run", 2)).rejects.toMatchObject({
      code: "run_not_retryable",
      status: 409,
    });

    const noFailedStep = makeRepo([parserStep(11, 1, "succeeded")]);
    noFailedStep.runs.push({ ...manualRun(singleParserSnapshot), status: "failed" });
    await expect(orchestratorOf(noFailedStep, outbox).retryStep("run", 2)).rejects.toMatchObject({
      code: "run_not_retryable",
      status: 409,
    });

    const noInputs = makeRepo([parserStep(11, 1, "failed")]);
    noInputs.runs.push({ ...manualRun(singleParserSnapshot), status: "failed" });
    await expect(orchestratorOf(noInputs, outbox).retryStep("run", 2)).rejects.toMatchObject({
      code: "run_not_retryable",
      status: 409,
    });
  });

  it("refuses retryStep while the run has an unresolved external operation", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    const run = await orch.start(startInput);
    await orch.handleFailed({
      run_id: "1",
      step_id: "10",
      step_no: 1,
      attempt_no: 1,
      error: "provider timeout",
    });

    const blocked = orchestratorOf(state, outbox, {
      listUnknown: async () => [{ operationKey: "op-unknown" }],
    });
    await expect(blocked.retryStep(run.publicId, 2)).rejects.toMatchObject({
      code: "external_operation_unresolved",
      status: 409,
    });
    expect(state.runs[0]!.status).toBe("failed");

    const cleared = orchestratorOf(state, outbox);
    const retried = await cleared.retryStep(run.publicId, 2);
    expect(retried.status).toBe("running");
  });

  it("recoverExpiredAttempts marks unknown external operations unresolved instead of lease_expired", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    const run = await orch.start(startInput);
    outbox.events.length = 0;
    state.attempts[0]!.leaseExpiresAt = new Date(Date.now() - 1000);

    const withUnknown = orchestratorOf(state, outbox, {
      listUnknown: async () => [{ operationKey: "op-unknown" }],
    });
    expect(await withUnknown.recoverExpiredAttempts()).toBe(1);
    expect(state.stepsOf()[0]).toMatchObject({
      status: "failed",
      error: "external_operation_unresolved",
    });
    expect(state.runs[0]).toMatchObject({
      status: "failed",
      error: "external_operation_unresolved",
    });
    expect(outbox.events[0]!.payload).toMatchObject({
      error: "external_operation_unresolved",
      retryable: false,
    });
    await expect(withUnknown.retryStep(run.publicId, 2)).rejects.toMatchObject({
      code: "external_operation_unresolved",
      status: 409,
    });
  });

  it("recoverExpiredAttempts times out expired leases once and fails step and run", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    await orch.start(startInput);
    outbox.events.length = 0;
    expect(await orch.recoverExpiredAttempts()).toBe(0);
    expect(state.stepsOf()[0]!.status).toBe("running");

    state.attempts[0]!.leaseExpiresAt = new Date(Date.now() - 1000);
    expect(await orch.recoverExpiredAttempts()).toBe(1);
    expect(state.attempts[0]).toMatchObject({ status: "timed_out", error: "lease_expired" });
    expect(state.attempts[0]!.finishedAt).toBeInstanceOf(Date);
    expect(state.stepsOf()[0]).toMatchObject({ status: "failed", error: "lease_expired" });
    expect(state.stepsOf()[0]!.leaseExpiresAt).toBeNull();
    expect(state.runs[0]).toMatchObject({ status: "failed", error: "lease_expired" });
    expect(outbox.events.map((event) => event.event_type)).toEqual([
      "pipeline.step.failed",
      "pipeline.run.failed",
    ]);
    expect(outbox.events[0]!.payload).toMatchObject({
      step_id: "10",
      attempt_no: 1,
      error: "lease_expired",
      retryable: false,
    });
    expect(await orch.recoverExpiredAttempts()).toBe(0);
    expect(outbox.events).toHaveLength(2);
  });

  it("propagates actorId into the initial artifact and keeps it for later steps", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    await orch.start({ ...startInput, actorId: 7 });
    expect(state.ledger[0]!.artifact.value).toMatchObject({ actor_id: 7 });
    outbox.events.length = 0;
    await orch.handleCompleted({
      run_id: "1",
      step_id: "10",
      step_no: 1,
      attempt_no: 1,
      artifacts: [irArtifact()],
    });
    await orch.handleCompleted({
      run_id: "1",
      step_id: "11",
      step_no: 2,
      attempt_no: 1,
      artifacts: [passagesArtifact()],
    });
    // The publish stage declares document_version as input; it must carry the actor.
    const requested = outbox.events
      .filter((event) => event.event_type === "pipeline.step.requested")
      .at(-1)!;
    const inputs = (requested.payload as { inputs: Record<string, StepArtifact> }).inputs;
    expect(inputs.document_version!.value).toMatchObject({ actor_id: 7 });
  });

  it("dispatcher stale-attempt failure cannot strand a retried run", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    const run = await orch.start(startInput);
    const staleRequested = outbox.events.find(
      (event) => event.event_type === "pipeline.step.requested",
    )!;
    await orch.handleFailed({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, error: "boom" });
    await orch.retryStep(run.publicId, 2);
    const currentRequested = outbox.events
      .filter((event) => event.event_type === "pipeline.step.requested")
      .at(-1)!;
    outbox.events.length = 0;

    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    plugins.register(
      {
        key: "parser-router",
        version: "1.0.0",
        kinds: ["parser"],
        configSchema: z.strictObject({ chain: z.array(z.string()).min(1) }),
        inputs: [ARTIFACTS.documentVersion],
        outputs: [ARTIFACTS.ir],
        supports: ["text", "excel"],
        stage: true,
      },
      {
        handle: async () => {
          throw new Error("late boom");
        },
      },
    );
    registerPipelineDispatcher(consumers, plugins, {
      db: state.db,
      repository: state.repo,
      outbox,
    });
    const dispatch = consumers.consumersFor("pipeline.step.requested")[0]!.handler;

    await dispatch(staleRequested);
    expect(state.stepsOf()[0]!.status).toBe("running");
    expect(state.runs[0]!.status).toBe("running");
    expect(outbox.events).toEqual([]);

    await dispatch(currentRequested);
    expect(state.stepsOf()[0]!.status).toBe("failed");
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.step.failed"]);
    await orch.handleFailed({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 2, error: "late boom" });
    expect(state.runs[0]!.status).toBe("failed");
  });

  it("run aggregate_version strictly increases across a retry to completion", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    const run = await orch.start(startInput);
    await orch.handleFailed({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, error: "boom" });
    await orch.retryStep(run.publicId, 2);
    await orch.handleCompleted({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 2, artifacts: [irArtifact()] });
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 2, attempt_no: 1, artifacts: [passagesArtifact()] });
    await orch.handleCompleted({ run_id: "1", step_id: "12", step_no: 3, attempt_no: 1, artifacts: [publishedArtifact()] });
    expect(state.runs[0]!.status).toBe("succeeded");
    const versions = outbox.events
      .filter((event) => event.aggregate_type === "pipeline_run")
      .map((event) => event.aggregate_version);
    expect(versions).toEqual([1, 2, 5]);
  });

  it("run aggregate_version strictly increases across repeated failures", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    const run = await orch.start(startInput);
    await orch.handleFailed({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, error: "boom" });
    await orch.retryStep(run.publicId, 2);
    await orch.handleFailed({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 2, error: "again" });
    expect(state.runs[0]!.status).toBe("failed");
    const versions = outbox.events
      .filter((event) => event.aggregate_type === "pipeline_run")
      .map((event) => event.aggregate_version);
    expect(versions).toEqual([1, 2, 3]);
  });

  it("run aggregate_version increases from started to completed on a clean run", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = orchestratorOf(state, outbox);
    await orch.start(startInput);
    await orch.handleCompleted({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, artifacts: [irArtifact()] });
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 2, attempt_no: 1, artifacts: [passagesArtifact()] });
    await orch.handleCompleted({ run_id: "1", step_id: "12", step_no: 3, attempt_no: 1, artifacts: [publishedArtifact()] });
    const versions = outbox.events
      .filter((event) => event.aggregate_type === "pipeline_run")
      .map((event) => event.aggregate_version);
    expect(versions).toEqual([1, 4]);
  });
});
