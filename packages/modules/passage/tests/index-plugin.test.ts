import { describe, expect, it } from "vitest";
import { parseEvent, type EventEnvelope } from "@corekg/contracts";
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
  config: { chunkerVersion: "v3" },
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
    payload: { versionId: 42, runId: "7", stepId: "12", stepNo: 2, attemptNo: 1 },
    status: "running",
    priority: 0,
    idempotencyKey: "index:7:2:1",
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
      passageIndexManifest.configSchema.safeParse({ chunkerVersion: "v3", extra: true }).success,
    ).toBe(false);
    expect(
      passageIndexManifest.configSchema.safeParse({ chunkerVersion: "v3", modelProfileId: 3 })
        .success,
    ).toBe(true);
    expect(
      passageIndexManifest.configSchema.safeParse({ chunkerVersion: "heading-v1" }).success,
    ).toBe(true);
    expect(
      passageIndexManifest.configSchema.safeParse({ chunkerVersion: "window-v1" }).success,
    ).toBe(true);
    expect(passageIndexManifest.configSchema.safeParse({ chunkerVersion: "v1" }).success).toBe(
      false,
    );
    expect(passageIndexManifest.configSchema.safeParse({ chunkerVersion: "v2" }).success).toBe(
      false,
    );
    expect(passageIndexManifest.configSchema.safeParse({ chunkerVersion: "v3" }).success).toBe(
      true,
    );
    expect(passageIndexManifest.configSchema.safeParse({ chunkerVersion: "v9" }).success).toBe(
      false,
    );
    expect(
      (passageIndexManifest.configSchema.parse({}) as { chunkerVersion: string }).chunkerVersion,
    ).toBe("v3");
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
        idempotencyKey: "index:7:2:1",
        orgId: 1,
        namespaceId: 2,
        payload: { versionId: 42, runId: "7", stepId: "12", stepNo: 2, attemptNo: 1 },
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
          attemptNo: 1,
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
    expect(calls).toEqual([{ versionId: 42, actorId: 0, publish: false, runId: 7 }]);
    expect(events.map((event) => event.event_type)).toEqual(["pipeline.step.completed"]);
    expect(events[0]!.aggregate_id).toBe("12");
    expect(events[0]!.payload).toEqual({
      run_id: "7",
      step_id: "12",
      step_no: 2,
      attempt_no: 1,
      artifacts: [
        {
          key: "passages",
          type: "corekg.passages",
          schema_version: "1.0",
          cardinality: "one",
          value: { version_id: "42", passage_count: 1, chunk_count: 1 },
        },
      ],
      plugin: "passage.index",
      plugin_version: "1.0.0",
    });
    expect(events[0]!.payload).not.toHaveProperty("outputs");
    expect(() => parseEvent(events[0]!)).not.toThrow();
  });

  it("emits attempt_no from the job metadata and rejects partial metadata", async () => {
    const events: EventEnvelope[] = [];
    const handler = createIndexJobHandler({
      db: fakeDb,
      outbox: {
        append: async (_trx: Trx, event: EventEnvelope) => {
          events.push(event);
        },
      } as OutboxWriter,
      service: {
        buildVersion: async () => ({
          passageCount: 2,
          chunkCount: 3,
          embeddedCount: 0,
          failedCount: 0,
          profileId: null,
        }),
      },
    });
    await handler(
      jobOf({
        payload: { versionId: 42, runId: "7", stepId: "12", stepNo: 2, attemptNo: 4 },
      }),
    );
    expect(events[0]!.payload).toMatchObject({
      attempt_no: 4,
      artifacts: [
        {
          value: { version_id: "42", passage_count: 2, chunk_count: 3 },
        },
      ],
    });

    const calls: unknown[] = [];
    const strict = createIndexJobHandler({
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
    await expect(
      strict(jobOf({ payload: { versionId: 42, runId: "7", stepId: "12", stepNo: 2 } })),
    ).rejects.toThrow("invalid_pipeline_meta");
    expect(calls).toEqual([]);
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
        payload: {
          versionId: 42,
          chunkerVersion: "window-v1",
          runId: "7",
          stepId: "12",
          stepNo: 2,
          attemptNo: 1,
        },
      }),
    );
    expect(calls).toEqual([
      { versionId: 42, actorId: 0, publish: false, chunkerVersion: "window-v1", runId: 7 },
    ]);
  });

  it("rejects a non-numeric run id in pipeline metadata", async () => {
    const handler = createIndexJobHandler({
      db: fakeDb,
      outbox: { append: async () => {} },
      service: {
        buildVersion: async () => ({
          passageCount: 0,
          chunkCount: 0,
          embeddedCount: 0,
          failedCount: 0,
          profileId: null,
        }),
      },
    });
    await expect(
      handler(
        jobOf({
          payload: { versionId: 42, runId: "abc", stepId: "12", stepNo: 2, attemptNo: 1 },
        }),
      ),
    ).rejects.toThrow("invalid_pipeline_meta");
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
    expect(events[0]!.payload).toMatchObject({
      run_id: "7",
      step_id: "12",
      step_no: 2,
      attempt_no: 1,
      error: "boom",
      retryable: false,
    });
    expect(() => parseEvent(events[0]!)).not.toThrow();
  });

  it("emits a terminal failure for present-but-invalid pipeline meta", async () => {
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
            passageCount: 0,
            chunkCount: 0,
            embeddedCount: 0,
            failedCount: 0,
            profileId: null,
          };
        },
      },
    });
    await expect(
      handler(
        jobOf({
          attempts: 1,
          maxAttempts: 5,
          payload: { versionId: 42, runId: "7", stepId: "12", stepNo: 2, attemptNo: 0 },
        }),
      ),
    ).rejects.toThrow("invalid_pipeline_meta");
    expect(calls).toEqual([]);
    expect(events.map((event) => event.event_type)).toEqual(["pipeline.step.failed"]);
    expect(events[0]!.aggregate_id).toBe("12");
    expect(events[0]!.payload).toMatchObject({
      run_id: "7",
      step_id: "12",
      step_no: 2,
      attempt_no: 1,
      error: "invalid_pipeline_meta",
      retryable: false,
    });
    expect(() => parseEvent(events[0]!)).not.toThrow();
  });

  it("keeps legacy no-meta failures free of pipeline events", async () => {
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
    await expect(
      handler(jobOf({ attempts: 5, maxAttempts: 5, payload: { versionId: 42 } })),
    ).rejects.toThrow("boom");
    expect(events).toEqual([]);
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
