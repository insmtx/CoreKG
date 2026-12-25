import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { EventEnvelope } from "@corekg/contracts";
import {
  AppError,
  ConsumerRegistry,
  createPluginRegistry,
  type Db,
  type OutboxWriter,
  type PluginStepResult,
  type StepArtifact,
  type StepRequest,
} from "@corekg/framework";
import { registerPipelineDispatcher } from "../src/application/dispatcher.js";
import type { PipelineRepository, Trx } from "../src/application/ports.js";

const fakeDb = {
  transaction: () => ({
    execute: <T>(fn: (trx: never) => Promise<T>) => fn({} as never),
  }),
} as unknown as Db;

const eventBase: EventEnvelope = {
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
  payload: {},
};

const irArtifact: StepArtifact = {
  key: "ir",
  type: "corekg.document.ir",
  schema_version: "1.0",
  cardinality: "one",
  value: { ir_uri: "file:///ir.json" },
};

function deps() {
  const events: EventEnvelope[] = [];
  const failed: Array<{ stepId: number; error: string; attemptNo?: number | undefined }> = [];
  const completed: number[] = [];
  const repository = {
    markStepFailed: async (_trx: Trx, stepId: number, error: string, attemptNo?: number) => {
      failed.push({ stepId, error, attemptNo });
      return true;
    },
    markStepCompleted: async (_trx: Trx, stepId: number) => {
      completed.push(stepId);
      return true;
    },
  } as unknown as PipelineRepository;
  const outbox: OutboxWriter = {
    append: async (_trx: Trx, event: EventEnvelope) => {
      events.push(event);
    },
  };
  return { db: fakeDb, repository, outbox, events, failed, completed };
}

function requestedPayload(overrides: Record<string, unknown> = {}) {
  return {
    run_id: "1",
    step_id: "9",
    step_no: 2,
    kind: "parser",
    plugin: "p",
    plugin_version: "1.0.0",
    ...overrides,
  };
}

function registerHandler(
  plugins: ReturnType<typeof createPluginRegistry>,
  handle: (step: StepRequest) => Promise<PluginStepResult>,
) {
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
    { handle },
  );
}

async function dispatch(
  consumers: ConsumerRegistry,
  payload: Record<string, unknown>,
) {
  const handler = consumers.consumersFor("pipeline.step.requested")[0]!.handler;
  await handler({ ...eventBase, payload });
}

describe("registerPipelineDispatcher", () => {
  it("routes to the matching plugin handler with attempt and inputs", async () => {
    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    const seen: StepRequest[] = [];
    registerHandler(plugins, async (step) => {
      seen.push(step);
      return { status: "accepted" };
    });
    const d = deps();
    registerPipelineDispatcher(consumers, plugins, d);
    await dispatch(consumers, requestedPayload({ attempt_no: 1, inputs: { ir: irArtifact } }));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      runId: "1",
      stepId: "9",
      stepNo: 2,
      attemptNo: 1,
      inputs: { ir: irArtifact },
    });
    expect(d.events).toEqual([]);
    expect(d.completed).toEqual([]);
  });

  it("defaults attemptNo to 1 and inputs to {}", async () => {
    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    const seen: StepRequest[] = [];
    registerHandler(plugins, async (step) => {
      seen.push(step);
      return { status: "accepted" };
    });
    const d = deps();
    registerPipelineDispatcher(consumers, plugins, d);
    await dispatch(consumers, requestedPayload({ attempt_no: "bogus" }));
    expect(seen[0]!.attemptNo).toBe(1);
    expect(seen[0]!.inputs).toEqual({});
  });

  it("emits step.completed with artifacts but does not mark the step completed", async () => {
    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    registerHandler(plugins, async () => ({ status: "completed", artifacts: [irArtifact] }));
    const d = deps();
    registerPipelineDispatcher(consumers, plugins, d);
    await dispatch(consumers, requestedPayload());
    expect(d.completed).toEqual([]);
    expect(d.events.map((event) => event.event_type)).toEqual(["pipeline.step.completed"]);
    expect(d.events[0]!.payload).toEqual({
      run_id: "1",
      step_id: "9",
      step_no: 2,
      attempt_no: 1,
      artifacts: [irArtifact],
      plugin: "p",
      plugin_version: "1.0.0",
    });
  });

  it("emits nothing for accepted results", async () => {
    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    registerHandler(plugins, async () => ({ status: "accepted" }));
    const d = deps();
    registerPipelineDispatcher(consumers, plugins, d);
    await dispatch(consumers, requestedPayload());
    expect(d.events).toEqual([]);
    expect(d.failed).toEqual([]);
  });

  it("records handler_unavailable failure for unknown plugins", async () => {
    const consumers = new ConsumerRegistry();
    const d = deps();
    registerPipelineDispatcher(consumers, createPluginRegistry(), d);
    await dispatch(consumers, requestedPayload({ plugin: "x", plugin_version: "1", step_no: 1 }));
    expect(d.failed).toEqual([{ stepId: 9, error: "handler_unavailable:x@1" }]);
    expect(d.events.map((event) => event.event_type)).toEqual(["pipeline.step.failed"]);
    expect(d.events[0]!.aggregate_id).toBe("9");
    expect(d.events[0]!.payload).toMatchObject({
      attempt_no: 1,
      error: "handler_unavailable:x@1",
      retryable: false,
    });
  });

  it("surfaces AppError codes and plain error messages as terminal failures", async () => {
    for (const [thrown, expected] of [
      [new AppError("run_superseded", 409, "superseded by a newer run"), "run_superseded"],
      [new Error("boom"), "boom"],
    ] as const) {
      const consumers = new ConsumerRegistry();
      const plugins = createPluginRegistry();
      registerHandler(plugins, async () => {
        throw thrown;
      });
      const d = deps();
      registerPipelineDispatcher(consumers, plugins, d);
      await dispatch(consumers, requestedPayload());
      expect(d.failed).toEqual([{ stepId: 9, error: expected }]);
      expect(d.events.map((event) => event.event_type)).toEqual(["pipeline.step.failed"]);
      expect(d.events[0]!.payload).toMatchObject({ error: expected, retryable: false, attempt_no: 1 });
    }
  });

  it("ignores requested events whose step_no is not a positive integer", async () => {
    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    const seen: StepRequest[] = [];
    registerHandler(plugins, async (step) => {
      seen.push(step);
      return { status: "accepted" };
    });
    const d = deps();
    registerPipelineDispatcher(consumers, plugins, d);
    for (const stepNo of [undefined, 0, -1, 1.5, "bogus"]) {
      await dispatch(consumers, requestedPayload({ step_no: stepNo }));
    }
    expect(seen).toEqual([]);
    expect(d.failed).toEqual([]);
    expect(d.events).toEqual([]);
  });

  it("cannot fail a newer attempt when a stale requested redelivery throws", async () => {
    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    registerHandler(plugins, async () => {
      throw new Error("boom");
    });
    const d = deps();
    const step = { attemptCount: 2, status: "running" as "running" | "failed" };
    d.repository.markStepFailed = async (
      _trx: Trx,
      stepId: number,
      error: string,
      attemptNo?: number,
    ) => {
      if (step.status !== "running") return false;
      if (attemptNo !== undefined && step.attemptCount !== attemptNo) return false;
      step.status = "failed";
      d.failed.push({ stepId, error, attemptNo });
      return true;
    };
    registerPipelineDispatcher(consumers, plugins, d);
    await dispatch(consumers, requestedPayload({ attempt_no: 1 }));
    expect(step.status).toBe("running");
    expect(d.failed).toEqual([]);
    expect(d.events).toEqual([]);
    await dispatch(consumers, requestedPayload({ attempt_no: 2 }));
    expect(step.status).toBe("failed");
    expect(d.failed).toEqual([{ stepId: 9, error: "boom", attemptNo: 2 }]);
    expect(d.events.map((event) => event.event_type)).toEqual(["pipeline.step.failed"]);
  });

  it("keeps legacy failure behavior when attempt_no is missing or invalid", async () => {
    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    registerHandler(plugins, async () => {
      throw new Error("boom");
    });
    const d = deps();
    registerPipelineDispatcher(consumers, plugins, d);
    await dispatch(consumers, requestedPayload({ attempt_no: "bogus" }));
    expect(d.failed).toEqual([{ stepId: 9, error: "boom" }]);
    expect(d.events.map((event) => event.event_type)).toEqual(["pipeline.step.failed"]);
    expect(d.events[0]!.payload).toMatchObject({ attempt_no: 1 });
  });
});
