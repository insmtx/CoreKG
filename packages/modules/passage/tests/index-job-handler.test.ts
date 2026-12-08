import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import type { Db, Job, OutboxWriter } from "@corekg/framework";
import { createIndexJobHandler } from "../src/index.js";

const jobOf = (overrides: Partial<Job> = {}): Job => ({
  id: 1,
  publicId: "job_1",
  orgId: 10,
  spaceId: 20,
  queue: "index",
  jobType: "document.index",
  payload: { versionId: 7 },
  status: "running",
  priority: 0,
  idempotencyKey: "test",
  attempts: 1,
  maxAttempts: 5,
  availableAt: new Date(0),
  lockedAt: null,
  lockedBy: "worker",
  leaseExpiresAt: null,
  lastError: "",
  deadLetterAt: null,
  cancelRequested: false,
  progress: 0,
  traceId: "",
  createdBy: 0,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  finishedAt: null,
  ...overrides,
});

const stepPayload = { versionId: 7, runId: 3, stepId: 9, stepNo: 2 };

function harness(error?: Error) {
  const built: Array<{ versionId: number; publish?: boolean }> = [];
  const events: EventEnvelope[] = [];
  const db = {
    transaction: () => ({ execute: async (fn: (trx: unknown) => Promise<unknown>) => fn({}) }),
  } as unknown as Db;
  const outbox: OutboxWriter = {
    append: async (_trx, event) => {
      events.push(event);
    },
  };
  const handler = createIndexJobHandler({
    buildVersion: async (input) => {
      if (error !== undefined) {
        throw error;
      }
      built.push(input);
    },
    db,
    outbox,
  });
  return { handler, built, events };
}

describe("document.index job handler", () => {
  it("does not publish pipeline step jobs and reports step.completed once", async () => {
    const { handler, built, events } = harness();

    await handler(jobOf({ payload: stepPayload }));

    expect(built).toEqual([{ versionId: 7, publish: false }]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "pipeline.step.completed",
      aggregate_type: "pipeline_step",
      aggregate_id: "9",
      org_id: "10",
      space_id: "20",
      payload: { run_id: "3", step_no: 2, outputs: {} },
    });
  });

  it("keeps publishing legacy jobs and emits no step event", async () => {
    const { handler, built, events } = harness();

    await handler(jobOf());

    expect(built).toEqual([{ versionId: 7, publish: true }]);
    expect(events).toEqual([]);
  });

  it("rethrows without a step.failed event while attempts remain", async () => {
    const { handler, events } = harness(new Error("boom"));

    await expect(handler(jobOf({ payload: stepPayload, attempts: 2, maxAttempts: 5 }))).rejects.toThrow(
      "boom",
    );

    expect(events).toEqual([]);
  });

  it("emits one terminal step.failed on the last attempt, then rethrows", async () => {
    const { handler, events } = harness(new Error("boom"));

    await expect(handler(jobOf({ payload: stepPayload, attempts: 5, maxAttempts: 5 }))).rejects.toThrow(
      "boom",
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "pipeline.step.failed",
      aggregate_id: "9",
      org_id: "10",
      space_id: "20",
      payload: { run_id: "3", step_no: 2, error: "boom", retryable: false },
    });
  });
});
