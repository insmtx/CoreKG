import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { EventEnvelope } from "@corekg/contracts";
import {
  AppError,
  ConsumerRegistry,
  createPluginCatalog,
  createPluginRegistry,
  type Db,
  type NamespacePluginGate,
  type OutboxWriter,
  type PluginCatalog,
} from "@corekg/framework";
import { ProfileService } from "../src/application/profile-service.js";
import { PipelineOrchestrator } from "../src/application/orchestrator.js";
import { registerPipelineDispatcher } from "../src/application/dispatcher.js";
import { processingWorkflowManifest } from "../src/plugins/processing-workflow-plugin.js";
import type {
  DocumentVersionPort,
  PipelineRepository,
  Trx,
} from "../src/application/ports.js";
import type { ProcessingProfile, StageSpec } from "../src/domain/profile.js";

const fakeDb = {
  transaction: () => ({
    execute: <T>(fn: (trx: never) => Promise<T>) => fn({} as never),
  }),
} as unknown as Db;

const disabledGate = (keys: string[]): NamespacePluginGate => ({
  isEnabled: async (_ns: number, key: string) => !keys.includes(key),
  isAnyEnabled: async (_ns: number, pluginKeys: readonly string[]) =>
    pluginKeys.some((key) => !keys.includes(key)),
  requireEnabled: async (_ns: number, key: string) => {
    if (keys.includes(key)) {
      throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
    }
  },
});

function catalog(): PluginCatalog {
  return createPluginCatalog([
    processingWorkflowManifest,
    {
      key: "parser-router",
      version: "1.0.0",
      kinds: ["parser"],
      configSchema: z.strictObject({ chain: z.array(z.string()).min(1) }),
      inputs: [],
      outputs: [],
      supports: ["text"],
    },
    {
      key: "passage.publish",
      version: "1.0.0",
      kinds: ["publisher"],
      configSchema: z.strictObject({}),
      inputs: [],
      outputs: [],
      supports: ["text"],
    },
  ]);
}

const stages = (): StageSpec[] => [
  { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
  { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
];

const profile: ProcessingProfile = {
  id: 1,
  publicId: "pf1",
  orgId: 1,
  namespaceId: 2,
  name: "wf",
  version: 1,
  contentKind: "text",
  stages: stages(),
  isDefault: true,
};

const startInput = {
  orgId: 1,
  namespaceId: 2,
  documentId: 3,
  versionId: 4,
  mimeType: "text/plain",
  fileName: "a.txt",
  contentKind: "text" as const,
};

function capture(error: unknown): AppError {
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

describe("processing.workflow plugin gate", () => {
  it("registers the capability manifest with a strict config schema", () => {
    const c = createPluginCatalog([processingWorkflowManifest]);
    expect(c.get("processing.workflow@1.0.0")?.defaultEnabled).toBe(true);
    expect(processingWorkflowManifest.configSchema.safeParse({}).success).toBe(true);
    expect(processingWorkflowManifest.configSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it("profile create rejects a disabled stage plugin with 409", async () => {
    const service = new ProfileService({
      db: fakeDb,
      repository: { findDefaultProfile: async () => undefined } as unknown as PipelineRepository,
      catalog: catalog(),
      gate: disabledGate(["parser-router"]),
    });
    const error = capture(
      await service
        .create({
          orgId: 1,
          namespaceId: 2,
          actorId: 3,
          name: "wf",
          contentKind: "text",
          stages: stages(),
        })
        .catch((e: unknown) => e),
    );
    expect(error.status).toBe(409);
    expect(error.code).toBe("plugin_disabled");
    expect(error.message).toBe("plugin_disabled:parser-router");
  });

  it("profile create rejects when processing.workflow is disabled with 409", async () => {
    const service = new ProfileService({
      db: fakeDb,
      repository: { findDefaultProfile: async () => undefined } as unknown as PipelineRepository,
      catalog: catalog(),
      gate: disabledGate(["processing.workflow"]),
    });
    const error = capture(
      await service
        .create({
          orgId: 1,
          namespaceId: 2,
          actorId: 3,
          name: "wf",
          contentKind: "text",
          stages: stages(),
        })
        .catch((e: unknown) => e),
    );
    expect(error.status).toBe(409);
    expect(error.code).toBe("plugin_disabled");
    expect(error.message).toBe("plugin_disabled:processing.workflow");
  });

  it("profile createVersion rejects a disabled stage plugin with 409", async () => {
    const service = new ProfileService({
      db: fakeDb,
      repository: { findProfileByPublicId: async () => profile } as unknown as PipelineRepository,
      catalog: catalog(),
      gate: disabledGate(["passage.publish"]),
    });
    const error = capture(
      await service
        .createVersion({
          orgId: 1,
          namespaceId: 2,
          actorId: 3,
          publicId: "pf1",
          stages: stages(),
        })
        .catch((e: unknown) => e),
    );
    expect(error.status).toBe(409);
    expect(error.code).toBe("plugin_disabled");
    expect(error.message).toBe("plugin_disabled:passage.publish");
  });

  it("profile activate rejects with 409 when processing.workflow is disabled", async () => {
    const service = new ProfileService({
      db: fakeDb,
      repository: {
        findProfileByPublicId: async () => profile,
      } as unknown as PipelineRepository,
      catalog: catalog(),
      gate: disabledGate(["processing.workflow"]),
    });
    const error = capture(
      await service
        .activate({ orgId: 1, namespaceId: 2, publicId: "pf1" })
        .catch((e: unknown) => e),
    );
    expect(error.status).toBe(409);
    expect(error.code).toBe("plugin_disabled");
    expect(error.message).toBe("plugin_disabled:processing.workflow");
  });

  it("run start rejects with 409 and creates no run when processing.workflow is disabled", async () => {
    let createRunCalls = 0;
    let setProfileVersionCalls = 0;
    const documentVersions: DocumentVersionPort = {
      setProfileVersion: async () => {
        setProfileVersionCalls += 1;
      },
      findVersionContext: async () => undefined,
    };
    const orchestrator = new PipelineOrchestrator({
      db: fakeDb,
      repository: {
        findDefaultProfile: async () => profile,
        findRunByVersion: async () => undefined,
        createRun: async () => {
          createRunCalls += 1;
          throw new Error("createRun must not be called");
        },
      } as unknown as PipelineRepository,
      outbox: { append: async () => {} } as OutboxWriter,
      catalog: catalog(),
      documentVersions,
      gate: disabledGate(["processing.workflow"]),
    });
    const error = capture(await orchestrator.start(startInput).catch((e: unknown) => e));
    expect(error.status).toBe(409);
    expect(error.code).toBe("plugin_disabled");
    expect(createRunCalls).toBe(0);
    expect(setProfileVersionCalls).toBe(0);
  });

  it("run start rejects with 409 when a stage plugin is disabled", async () => {
    let createRunCalls = 0;
    const orchestrator = new PipelineOrchestrator({
      db: fakeDb,
      repository: {
        findDefaultProfile: async () => profile,
        findRunByVersion: async () => undefined,
        createRun: async () => {
          createRunCalls += 1;
          throw new Error("createRun must not be called");
        },
      } as unknown as PipelineRepository,
      outbox: { append: async () => {} } as OutboxWriter,
      catalog: catalog(),
      documentVersions: {
        setProfileVersion: async () => {},
        findVersionContext: async () => undefined,
      },
      gate: disabledGate(["parser-router"]),
    });
    const error = capture(await orchestrator.start(startInput).catch((e: unknown) => e));
    expect(error.status).toBe(409);
    expect(error.message).toBe("plugin_disabled:parser-router");
    expect(createRunCalls).toBe(0);
  });

  it("dispatcher fails the step with plugin_disabled and never calls the handler", async () => {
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
        },
      },
    );
    const events: EventEnvelope[] = [];
    const failed: { stepId: number; error: string }[] = [];
    const repository = {
      markStepFailed: async (_trx: Trx, stepId: number, error: string) => {
        failed.push({ stepId, error });
        return true;
      },
    } as unknown as PipelineRepository;
    const outbox: OutboxWriter = {
      append: async (_trx: Trx, event: EventEnvelope) => {
        events.push(event);
      },
    };
    registerPipelineDispatcher(consumers, plugins, {
      db: fakeDb,
      repository,
      outbox,
      gate: disabledGate(["p"]),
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
        step_no: 2,
        kind: "parser",
        plugin: "p",
        plugin_version: "1.0.0",
      },
    });
    expect(handled).toBe(0);
    expect(failed).toEqual([{ stepId: 9, error: "plugin_disabled:p" }]);
    const failedEvent = events.find((event) => event.event_type === "pipeline.step.failed");
    expect(failedEvent?.payload).toEqual({
      run_id: "1",
      step_id: "9",
      step_no: 2,
      error: "plugin_disabled:p",
      retryable: false,
    });
  });
});
