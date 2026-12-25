import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ARTIFACTS, type EventEnvelope } from "@corekg/contracts";
import {
  createPluginCatalog,
  type ArtifactContract,
  type Db,
  type OutboxWriter,
  type PluginCatalog,
} from "@corekg/framework";
import { PipelineOrchestrator, builtInDefaultStages } from "../src/application/orchestrator.js";
import type {
  DocumentVersionPort,
  PipelineRepository,
  Trx,
} from "../src/application/ports.js";
import { validateProfileStages, type ProcessingProfile, type StageSpec } from "../src/domain/profile.js";
import type { PipelineRun, PipelineStep, RunStatus } from "../src/domain/run.js";

class FakeOutbox implements OutboxWriter {
  readonly events: EventEnvelope[] = [];
  async append(_trx: Trx, event: EventEnvelope): Promise<void> {
    this.events.push(event);
  }
}

const fakeDb = {
  transaction: () => ({
    execute: <T>(fn: (trx: never) => Promise<T>) => fn({} as never),
  }),
} as unknown as Db;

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

function makeRepo(initialSteps: PipelineStep[] = []) {
  let profile: ProcessingProfile | undefined;
  const runs: PipelineRun[] = [];
  const runKeys = new Map<number, string>();
  const createRunInputs: Array<Parameters<PipelineRepository["createRun"]>[1]> = [];
  let steps: PipelineStep[] = initialSteps;
  let generation = 0;
  let nextRunId = 1;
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
          runKeys.get(run.id) === input.idempotencyKey,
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
      };
      runs.push(run);
      runKeys.set(run.id, input.idempotencyKey);
      return run;
    },
    createSteps: async (_trx, _runId, stages: StageSpec[]) => {
      steps = stages.map((stage, index) => ({
        id: index + 10,
        stepNo: index + 1,
        kind: stage.kind,
        plugin: stage.plugin.split("@")[0]!,
        pluginVersion: stage.plugin.split("@")[1]!,
        config: stage.config,
        configHash: stage.configHash ?? "",
        status: "pending" as const,
      }));
      return steps;
    },
    findRunByPublicId: async () => runs[0],
    findRunDetail: async () => undefined,
    listRuns: async () => ({ items: [], total: 0 }),
    findRunByIdempotencyKey: async (versionId, key) =>
      runs.find(
        (run) => run.documentVersionId === versionId && runKeys.get(run.id) === key,
      ),
    findRunById: async (runId) => runs.find((run) => run.id === runId) ?? runs[0],
    findSteps: async () => steps,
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
    markStepFailed: async (_trx, stepId, error) => {
      const step = steps.find((item) => item.id === stepId);
      if (step === undefined || (step.status !== "pending" && step.status !== "running")) {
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
  };
  return {
    repo,
    runs,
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

describe("PipelineOrchestrator", () => {
  it("starts a run, emits started+requested, and is idempotent", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const resets: number[] = [];
    const orch = new PipelineOrchestrator({
      db: fakeDb,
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
    expect(requested.payload).toMatchObject({ plugin: "parser-router", step_no: 1 });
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

  it("is idempotent per key and supersedes older runs on a new key", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const resets: number[] = [];
    const orch = new PipelineOrchestrator({
      db: fakeDb,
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

  it("emits next requested after completed", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo();
    const orch = new PipelineOrchestrator({
      db: fakeDb,
      repository: state.repo,
      outbox,
      catalog: catalog(),
      documentVersions,
    });
    await orch.start(startInput);
    outbox.events.length = 0;
    await orch.handleCompleted({ run_id: "1", step_id: "10", step_no: 1 });
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.step.requested"]);
    expect(outbox.events[0]!.payload).toMatchObject({ step_no: 2, plugin: "passage.index" });
  });

  it("finishes run when last step completes and ignores repeats", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([
      {
        id: 11,
        stepNo: 1,
        kind: "parser",
        plugin: "p",
        pluginVersion: "1",
        config: {},
        status: "running",
      },
    ]);
    state.runs.push({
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
    });
    const orch = new PipelineOrchestrator({
      db: fakeDb,
      repository: state.repo,
      outbox,
      catalog: catalog(),
      documentVersions,
    });
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 1 });
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.run.completed"]);
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 1 });
    expect(outbox.events).toHaveLength(1);
  });

  it("fails run on step failed and ignores later failures", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([
      {
        id: 11,
        stepNo: 1,
        kind: "parser",
        plugin: "p",
        pluginVersion: "1",
        config: {},
        status: "running",
      },
    ]);
    state.runs.push({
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
    });
    const orch = new PipelineOrchestrator({
      db: fakeDb,
      repository: state.repo,
      outbox,
      catalog: catalog(),
      documentVersions,
    });
    await orch.handleFailed({ run_id: "1", step_id: "11", step_no: 1, error: "boom" });
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.run.failed"]);
    expect(state.runs[0]!.status).toBe("failed");
    await orch.handleFailed({ run_id: "1", step_id: "11", step_no: 1, error: "again" });
    expect(outbox.events).toHaveLength(1);
  });

  it("finishes the run when the step was already marked failed by the dispatcher", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([
      {
        id: 11,
        stepNo: 1,
        kind: "parser",
        plugin: "p",
        pluginVersion: "1",
        config: {},
        status: "failed",
        error: "unknown plugin",
      },
    ]);
    state.runs.push({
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
    });
    const orch = new PipelineOrchestrator({
      db: fakeDb,
      repository: state.repo,
      outbox,
      catalog: catalog(),
      documentVersions,
    });
    await orch.handleFailed({ run_id: "1", step_id: "11", step_no: 1, error: "unknown plugin" });
    expect(state.runs[0]!.status).toBe("failed");
    expect(outbox.events.map((event) => event.event_type)).toEqual(["pipeline.run.failed"]);
  });

  it("ignores completed events for pending or non-running steps", async () => {
    const outbox = new FakeOutbox();
    const state = makeRepo([
      {
        id: 10,
        stepNo: 1,
        kind: "parser",
        plugin: "p",
        pluginVersion: "1",
        config: {},
        status: "running",
      },
      {
        id: 11,
        stepNo: 2,
        kind: "index",
        plugin: "p",
        pluginVersion: "1",
        config: {},
        status: "pending",
      },
    ]);
    state.runs.push({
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
    });
    const orch = new PipelineOrchestrator({
      db: fakeDb,
      repository: state.repo,
      outbox,
      catalog: catalog(),
      documentVersions,
    });
    await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 2 });
    expect(outbox.events).toEqual([]);
    expect(state.stepsOf()[1]!.status).toBe("pending");
  });
});
