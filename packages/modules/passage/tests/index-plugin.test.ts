import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import type {
  Db,
  JobQueue,
  OutboxWriter,
  StepRequest,
  SubmitJobInput,
} from "@corekg/framework";
import {
  createPassageIndexEnqueuer,
  createPassageIndexHandler,
  passageIndexManifest,
  type StepVersionLookup,
} from "../src/index.js";

const stepOf = (overrides: Partial<StepRequest> = {}): StepRequest => ({
  runId: 3,
  stepId: 9,
  stepNo: 2,
  orgId: 10,
  spaceId: 20,
  kind: "index",
  plugin: "passage.index",
  pluginVersion: "1.0.0",
  config: {},
  inputs: [],
  ...overrides,
});

function harness(options: {
  version?: { versionId: number; orgId: number; spaceId: number } | undefined;
  submitError?: Error;
} = {}) {
  const submitted: SubmitJobInput[] = [];
  const events: EventEnvelope[] = [];
  const lookup: StepVersionLookup = {
    versionForRun: async () => options.version,
  };
  const jobs = {
    submit: async (input: SubmitJobInput) => {
      if (options.submitError !== undefined) {
        throw options.submitError;
      }
      submitted.push(input);
      return { created: true, job: {} };
    },
  } as unknown as JobQueue;
  const db = {
    transaction: () => ({ execute: async (fn: (trx: unknown) => Promise<unknown>) => fn({}) }),
  } as unknown as Db;
  const outbox: OutboxWriter = {
    append: async (_trx, event) => {
      events.push(event);
    },
  };
  const handler = createPassageIndexHandler({
    lookup,
    enqueuer: createPassageIndexEnqueuer(db, { jobs }),
    db,
    outbox,
  });
  return { handler, submitted, events };
}

describe("passage.index manifest", () => {
  it("is an index plugin for text versions", () => {
    expect(passageIndexManifest).toMatchObject({
      name: "passage.index",
      version: "1.0.0",
      kind: "index",
      inputs: ["ir"],
      outputs: ["passages"],
      supports: ["text"],
    });
  });
});

describe("passage.index handler", () => {
  it("submits the index job carrying the step coordinates", async () => {
    const { handler, submitted, events } = harness({
      version: { versionId: 7, orgId: 10, spaceId: 20 },
    });

    await handler.handle(stepOf());

    expect(events).toEqual([]);
    expect(submitted).toEqual([
      {
        queue: "index",
        jobType: "document.index",
        idempotencyKey: "index:7:v2",
        payload: { versionId: 7, runId: 3, stepId: 9, stepNo: 2 },
        orgId: 10,
        spaceId: 20,
        maxAttempts: 5,
      },
    ]);
  });

  it("emits step.failed without submitting when the run has no version", async () => {
    const { handler, submitted, events } = harness({ version: undefined });

    await expect(handler.handle(stepOf())).resolves.toBeUndefined();

    expect(submitted).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "pipeline.step.failed",
      aggregate_type: "pipeline_step",
      aggregate_id: "9",
      payload: { run_id: "3", step_no: 2, error: "version_not_found", retryable: false },
    });
  });

  it("emits step.failed and resolves when the enqueue throws", async () => {
    const { handler, events } = harness({
      version: { versionId: 7, orgId: 10, spaceId: 20 },
      submitError: new Error("queue_down"),
    });

    await expect(handler.handle(stepOf())).resolves.toBeUndefined();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "pipeline.step.failed",
      payload: { error: "queue_down", retryable: false },
    });
  });
});
