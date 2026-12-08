import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import type { Db, OutboxWriter, StepRequest } from "@corekg/framework";
import {
  PublishService,
  createDocumentPublishHandler,
  documentPublishManifest,
  type StepVersionLookup,
} from "../src/index.js";

const stepOf = (overrides: Partial<StepRequest> = {}): StepRequest => ({
  runId: 3,
  stepId: 12,
  stepNo: 3,
  orgId: 10,
  spaceId: 20,
  kind: "publisher",
  plugin: "document.publish",
  pluginVersion: "1.0.0",
  config: {},
  inputs: [],
  ...overrides,
});

function harness(options: {
  version?: { versionId: number; orgId: number; spaceId: number } | undefined;
  publishError?: Error;
} = {}) {
  const published: Array<{ versionId: number; actorId?: number }> = [];
  const events: EventEnvelope[] = [];
  const lookup: StepVersionLookup = {
    versionForRun: async () => options.version,
  };
  const db = {
    transaction: () => ({ execute: async (fn: (trx: unknown) => Promise<unknown>) => fn({}) }),
  } as unknown as Db;
  const outbox: OutboxWriter = {
    append: async (_trx, event) => {
      events.push(event);
    },
  };
  const publish = new PublishService({
    publisher: {
      publish: async (input) => {
        if (options.publishError !== undefined) {
          throw options.publishError;
        }
        published.push(input);
      },
    },
  });
  const handler = createDocumentPublishHandler({ lookup, publish, db, outbox });
  return { handler, published, events };
}

describe("document.publish manifest", () => {
  it("is a publisher for text and excel pipelines", () => {
    expect(documentPublishManifest).toMatchObject({
      name: "document.publish",
      version: "1.0.0",
      kind: "publisher",
      inputs: ["passages"],
      outputs: [],
      supports: ["text", "excel"],
    });
  });
});

describe("document.publish handler", () => {
  it("publishes the version then emits step.completed", async () => {
    const { handler, published, events } = harness({
      version: { versionId: 7, orgId: 10, spaceId: 20 },
    });

    await handler.handle(stepOf());

    expect(published).toEqual([{ versionId: 7 }]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "pipeline.step.completed",
      aggregate_type: "pipeline_step",
      aggregate_id: "12",
      aggregate_version: 1,
      payload: { run_id: "3", step_no: 3, outputs: {} },
    });
  });

  it("emits step.failed without publishing when the run has no version", async () => {
    const { handler, published, events } = harness({ version: undefined });

    await handler.handle(stepOf());

    expect(published).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "pipeline.step.failed",
      payload: { run_id: "3", step_no: 3, error: "version_not_found", retryable: false },
    });
  });

  it("emits step.failed and resolves on a terminal publish error", async () => {
    const { handler, events } = harness({
      version: { versionId: 7, orgId: 10, spaceId: 20 },
      publishError: new Error("publish_down"),
    });

    await expect(handler.handle(stepOf())).resolves.toBeUndefined();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "pipeline.step.failed",
      payload: { error: "publish_down", retryable: false },
    });
  });
});
