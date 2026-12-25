import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ARTIFACTS, type EventEnvelope } from "@corekg/contracts";
import {
  ConsumerRegistry,
  createPluginCatalog,
  createPluginRegistry,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import { ProfileService } from "../src/application/profile-service.js";
import { PipelineOrchestrator } from "../src/application/orchestrator.js";
import { registerPipelineDispatcher } from "../src/application/dispatcher.js";
import * as pipeline from "../src/index.js";
import type { CreateRunInput, DocumentVersionPort, PipelineRepository, Trx } from "../src/application/ports.js";
import type { PipelineRun, PipelineStep } from "../src/domain/run.js";
import type { ProcessingProfile, StageSpec } from "../src/domain/profile.js";

const fakeDb = {
  transaction: () => ({
    execute: <T>(fn: (trx: never) => Promise<T>) => fn({} as never),
  }),
} as unknown as Db;

function catalog() {
  return createPluginCatalog([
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
      key: "passage.index",
      version: "1.0.0",
      kinds: ["index"],
      configSchema: z.strictObject({ chunkerVersion: z.string().optional() }),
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

const stages = (): StageSpec[] => [
  { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
  { kind: "index", plugin: "passage.index@1.0.0", config: { chunkerVersion: "v2" } },
  { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
];

const profile: ProcessingProfile = {
  id: 1,
  publicId: "pf1",
  orgId: 1,
  namespaceId: 2,
  name: "wf",
  version: 1,
  purpose: "document_ingestion",
  contentKind: "text",
  stages: stages(),
  isDefault: true,
};

describe("processing chain has no namespace plugin gate", () => {
  it("no longer exports the retired processing.workflow manifest", () => {
    expect("processingWorkflowManifest" in pipeline).toBe(false);
  });

  it("profile create/createVersion/activate work without plugin enable/disable state", async () => {
    const repo = {
      findDefaultProfile: async () => undefined,
      findProfileByPublicId: async () => profile,
      nextProfileVersion: async () => 1,
      insertProfile: async (_trx: unknown, input: Record<string, unknown>) => ({
        id: 2,
        publicId: "pf2",
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        name: input.name,
        version: input.version,
        purpose: input.purpose,
        contentKind: input.contentKind,
        stages: input.stages,
        isDefault: input.isDefault,
      }),
      setDefault: async () => {},
    } as unknown as PipelineRepository;
    const service = new ProfileService({ db: fakeDb, repository: repo, catalog: catalog() });
    await expect(
      service.create({
        orgId: 1,
        namespaceId: 2,
        actorId: 3,
        name: "wf",
        contentKind: "text",
        stages: stages(),
      }),
    ).resolves.toMatchObject({ purpose: "document_ingestion" });
    await expect(
      service.createVersion({
        orgId: 1,
        namespaceId: 2,
        actorId: 3,
        publicId: "pf1",
        stages: stages(),
      }),
    ).resolves.toMatchObject({ purpose: "document_ingestion" });
    await expect(
      service.activate({ orgId: 1, namespaceId: 2, publicId: "pf1" }),
    ).resolves.toMatchObject({ publicId: "pf1", isDefault: true });
  });

  it("orchestrator starts a run with stage plugins and no processing.workflow gate", async () => {
    const events: EventEnvelope[] = [];
    let run: PipelineRun | undefined;
    let steps: PipelineStep[] = [];
    const repo = {
      findDefaultProfile: async () => profile,
      lockVersionForStart: async () => ({
        orgId: 1,
        namespaceId: 2,
        documentId: 3,
        generation: 0,
        contentKind: "text",
      }),
      bumpGeneration: async () => 1,
      cancelRunningRuns: async () => 0,
      findRunByIdempotencyKey: async () => undefined,
      createRun: async (_trx: Trx, input: CreateRunInput) => {
        run = {
          id: 1,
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
        return run;
      },
      createSteps: async (_trx: Trx, _runId: number, specs: StageSpec[]) => {
        steps = specs.map((spec, index) => ({
          id: index + 10,
          stepNo: index + 1,
          kind: spec.kind,
          plugin: spec.plugin.split("@")[0]!,
          pluginVersion: spec.plugin.split("@")[1]!,
          config: spec.config,
          status: "pending",
        }));
        return steps;
      },
      markStepRunning: async (_trx: Trx, stepId: number) => {
        const step = steps.find((item) => item.id === stepId);
        if (step !== undefined) step.status = "running";
      },
      incrementAttemptCount: async (_trx: Trx, stepId: number) => {
        const step = steps.find((item) => item.id === stepId);
        if (step === undefined) return 1;
        step.attemptCount = (step.attemptCount ?? 0) + 1;
        return step.attemptCount;
      },
      createAttempt: async () => {},
      insertArtifacts: async () => {},
      updateStepInput: async () => {},
    } as unknown as PipelineRepository;
    const documentVersions: DocumentVersionPort = {
      setProfileVersion: async () => {},
      resetForReparse: async () => {},
      findVersionContext: async () => undefined,
    };
    const outbox: OutboxWriter = {
      append: async (_trx: Trx, event: EventEnvelope) => {
        events.push(event);
      },
    };
    const orchestrator = new PipelineOrchestrator({
      db: fakeDb,
      repository: repo,
      outbox,
      catalog: catalog(),
      documentVersions,
    });
    const started = await orchestrator.start({
      origin: "initial",
      orgId: 1,
      namespaceId: 2,
      documentId: 3,
      versionId: 4,
      mimeType: "text/plain",
      fileName: "a.txt",
      contentKind: "text",
    });
    expect(started.id).toBe(run?.id);
    expect(steps.every((step) => step.status === "running" || step.status === "pending")).toBe(true);
    expect(events.map((event) => event.event_type)).toEqual([
      "pipeline.run.started",
      "pipeline.step.requested",
    ]);
  });

  it("dispatcher invokes a registered stage handler without a plugin gate", async () => {
    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    let handled = 0;
    plugins.register(
      {
        key: "p",
        version: "1.0.0",
        kinds: ["parser"],
        configSchema: z.strictObject({}),
        inputs: [],
        outputs: [],
        supports: ["text"],
      },
      {
        handle: async () => {
          handled += 1;
          return { status: "accepted" };
        },
      },
    );
    const repository = {
      markStepFailed: async () => true,
    } as unknown as PipelineRepository;
    registerPipelineDispatcher(consumers, plugins, {
      db: fakeDb,
      repository,
      outbox: { append: async () => {} },
    });
    const handler = consumers.consumersFor("pipeline.step.requested")[0]!.handler;
    await handler({
      event_id: "e1",
      event_type: "pipeline.step.requested",
      event_version: 1,
      aggregate_type: "pipeline_step",
      aggregate_id: "9",
      aggregate_version: 1,
      org_id: "1",
      namespace_id: "2",
      occurred_at: new Date().toISOString(),
      trace_id: "t1",
      payload: {
        run_id: "1",
        step_id: "9",
        step_no: 1,
        kind: "parser",
        plugin: "p",
        plugin_version: "1.0.0",
      },
    });
    expect(handled).toBe(1);
  });
});
