import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import type { Db, Job, OutboxWriter, StepRequest } from "@corekg/framework";
import type { Trx } from "../src/application/ports.js";
import {
  createIndexJobHandler,
  createPassageIndexHandler,
  passageIndexManifest,
} from "../src/plugins/index-plugin.js";

const fakeTrx = {
  getExecutor() {
    return this;
  },
  withPlugins() {
    return this;
  },
  transformQuery(node: unknown) {
    return node;
  },
  compileQuery(node: unknown) {
    return node;
  },
  executeQuery: async () => ({ rows: [], numAffectedRows: 0n }),
};
const fakeDb = {
  transaction: () => ({
    execute: <T>(fn: (trx: unknown) => Promise<T>) => fn(fakeTrx),
  }),
} as unknown as Db;

const irArtifact = {
  key: "ir",
  type: "corekg.document.ir",
  schema_version: "1.0",
  cardinality: "one",
  value: { version_id: "42", ir_uri: "file:///ir.json" },
};

const step: StepRequest = {
  runId: "7",
  stepId: "12",
  stepNo: 2,
  attemptNo: 1,
  orgId: 1,
  namespaceId: 2,
  kind: "index",
  plugin: "passage.index",
  pluginVersion: "1.0.0",
  config: { chunkerVersion: "v2" },
  inputs: { ir: irArtifact },
};

const jobOf = (overrides: Partial<Job>): Job =>
  ({
    id: 1,
    publicId: "job1",
    orgId: 1,
    namespaceId: 2,
    queue: "index",
    jobType: "document.index",
    payload: { versionId: 42, runId: "7", stepId: "12", stepNo: 2 },
    status: "running",
    priority: 0,
    idempotencyKey: "index:7:2",
    attempts: 1,
    maxAttempts: 5,
    availableAt: new Date(),
    lockedAt: new Date(),
    lockedBy: "worker",
    leaseExpiresAt: null,
    lastError: "",
    deadLetterAt: null,
    cancelRequested: false,
    progress: 0,
    traceId: "t",
    createdBy: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    finishedAt: null,
    ...overrides,
  }) as Job;

describe("passage.index plugin", () => {
  it("declares index manifest with config validation", () => {
    expect(passageIndexManifest.key).toBe("passage.index");
    expect(passageIndexManifest.kinds).toEqual(["index"]);
    expect(passageIndexManifest.defaultEnabled).toBe(true);
    expect(passageIndexManifest.supports).toEqual(["text"]);
    expect(passageIndexManifest.configSchema.safeParse({ chunkerVersion: "" }).success).toBe(false);
    expect(
      passageIndexManifest.configSchema.safeParse({ chunkerVersion: "v1", extra: true }).success,
    ).toBe(false);
    expect(
      passageIndexManifest.configSchema.safeParse({ chunkerVersion: "v1", modelProfileId: 3 })
        .success,
    ).toBe(true);
    expect(
      passageIndexManifest.configSchema.safeParse({ chunkerVersion: "heading-v1" }).success,
    ).toBe(true);
    expect(
      passageIndexManifest.configSchema.safeParse({ chunkerVersion: "window-v1" }).success,
    ).toBe(true);
    expect(passageIndexManifest.configSchema.safeParse({ chunkerVersion: "v2" }).success).toBe(
      true,
    );
    expect(passageIndexManifest.configSchema.safeParse({ chunkerVersion: "v9" }).success).toBe(
      false,
    );
    expect(
      (passageIndexManifest.configSchema.parse({}) as { chunkerVersion: string }).chunkerVersion,
    ).toBe("v2");
  });

  it("submits an index job carrying pipeline metadata and returns accepted", async () => {
    const submitted: unknown[] = [];
    const handler = createPassageIndexHandler({
      jobs: {
        submit: async (input: unknown) => {
          submitted.push(input);
          return { created: true, job: {} };
        },
      } as never,
    });
    const result = await handler.handle(step);
    expect(result).toEqual({ status: "accepted" });
    expect(submitted).toEqual([
      expect.objectContaining({
        queue: "index",
        jobType: "document.index",
        idempotencyKey: "index:7:2",
        orgId: 1,
        namespaceId: 2,
        payload: { versionId: 42, runId: "7", stepId: "12", stepNo: 2 },
      }),
    ]);
  });

  it("accepts legacy flat inputs and rejects missing version with AppError", async () => {
    const submitted: unknown[] = [];
    const handler = createPassageIndexHandler({
      jobs: {
        submit: async (input: unknown) => {
          submitted.push(input);
          return { created: true, job: {} };
        },
      } as never,
    });
    await handler.handle({ ...step, inputs: { document_version_id: "42" } });
    expect(submitted).toHaveLength(1);
    await expect(handler.handle({ ...step, inputs: {} })).rejects.toMatchObject({
      code: "document_version_required",
    });
    await expect(
      handler.handle({ ...step, inputs: { ir: { ...irArtifact, value: {} } } }),
    ).rejects.toMatchObject({ code: "document_version_required" });
  });

  it("forwards a non-default chunker strategy in the index job", async () => {
    const submitted: unknown[] = [];
    const handler = createPassageIndexHandler({
      jobs: {
        submit: async (input: unknown) => {
          submitted.push(input);
          return { created: true, job: {} };
        },
      } as never,
    });
    await handler.handle({ ...step, config: { chunkerVersion: "heading-v1" } });
    expect(submitted).toEqual([
      expect.objectContaining({
        payload: {
          versionId: 42,
          chunkerVersion: "heading-v1",
          runId: "7",
          stepId: "12",
          stepNo: 2,
        },
      }),
    ]);
  });

  it("builds without publishing and emits step.completed", async () => {
    const events: EventEnvelope[] = [];
    const calls: unknown[] = [];
    const handler = createIndexJobHandler({
      db: fakeDb,
      outbox: {
        append: async (_trx: Trx, event: EventEnvelope) => {
          events.push(event);
        },
      } as OutboxWriter,
      service: {
        buildVersion: async (input) => {
          calls.push(input);
          return {
            passageCount: 1,
            chunkCount: 1,
            embeddedCount: 0,
            failedCount: 0,
            profileId: null,
          };
        },
      },
    });
    await handler(jobOf({}));
    expect(calls).toEqual([{ versionId: 42, actorId: 0, publish: false }]);
    expect(events.map((event) => event.event_type)).toEqual(["pipeline.step.completed"]);
    expect(events[0]!.aggregate_id).toBe("12");
    expect(events[0]!.payload).toMatchObject({
      run_id: "7",
      step_id: "12",
      step_no: 2,
      plugin: "passage.index",
    });
  });

  it("forwards a job chunker strategy to buildVersion", async () => {
    const calls: unknown[] = [];
    const handler = createIndexJobHandler({
      db: fakeDb,
      outbox: { append: async () => {} },
      service: {
        buildVersion: async (input) => {
          calls.push(input);
          return {
            passageCount: 1,
            chunkCount: 1,
            embeddedCount: 0,
            failedCount: 0,
            profileId: null,
          };
        },
      },
    });
    await handler(
      jobOf({
        payload: { versionId: 42, chunkerVersion: "window-v1", runId: "7", stepId: "12", stepNo: 2 },
      }),
    );
    expect(calls).toEqual([
      { versionId: 42, actorId: 0, publish: false, chunkerVersion: "window-v1" },
    ]);
  });

  it("emits step.failed only on the final attempt", async () => {
    const events: EventEnvelope[] = [];
    const handler = createIndexJobHandler({
      db: fakeDb,
      outbox: {
        append: async (_trx: Trx, event: EventEnvelope) => {
          events.push(event);
        },
      } as OutboxWriter,
      service: {
        buildVersion: async () => {
          throw new Error("boom");
        },
      },
    });
    await expect(handler(jobOf({ attempts: 1, maxAttempts: 5 }))).rejects.toThrow("boom");
    expect(events).toEqual([]);

    await expect(handler(jobOf({ attempts: 5, maxAttempts: 5 }))).rejects.toThrow("boom");
    expect(events.map((event) => event.event_type)).toEqual(["pipeline.step.failed"]);
    expect(events[0]!.aggregate_id).toBe("12");
    expect(events[0]!.payload).toMatchObject({ error: "boom", retryable: false });
  });

  it("keeps publish default for legacy index jobs", async () => {
    const calls: unknown[] = [];
    const handler = createIndexJobHandler({
      db: fakeDb,
      outbox: { append: async () => {} },
      service: {
        buildVersion: async (input) => {
          calls.push(input);
          return {
            passageCount: 0,
            chunkCount: 0,
            embeddedCount: 0,
            failedCount: 0,
            profileId: null,
          };
        },
      },
    });
    await handler(jobOf({ payload: { versionId: 42 } }));
    expect(calls).toEqual([{ versionId: 42, actorId: 0, publish: true }]);
  });
});
