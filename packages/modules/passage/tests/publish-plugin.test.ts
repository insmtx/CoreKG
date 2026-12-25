import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import type { Db, OutboxWriter, StepRequest } from "@corekg/framework";
import type { Trx } from "../src/application/ports.js";
import {
  createPassagePublishHandler,
  passagePublishManifest,
} from "../src/plugins/publish-plugin.js";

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

const step: StepRequest = {
  runId: "7",
  stepId: "13",
  stepNo: 3,
  orgId: 1,
  namespaceId: 2,
  kind: "publisher",
  plugin: "passage.publish",
  pluginVersion: "1.0.0",
  config: {},
  inputs: { document_version_id: "42" },
};

describe("passage.publish plugin", () => {
  it("declares a text publisher manifest with strict config validation", () => {
    expect(passagePublishManifest.key).toBe("passage.publish");
    expect(passagePublishManifest.kinds).toEqual(["publisher"]);
    expect(passagePublishManifest.defaultEnabled).toBe(true);
    expect(passagePublishManifest.supports).toEqual(["text"]);
    expect(passagePublishManifest.configSchema.safeParse({}).success).toBe(true);
    expect(passagePublishManifest.configSchema.safeParse({ extra: true }).success).toBe(false);
  });

  it("publishes and emits step.completed", async () => {
    const events: EventEnvelope[] = [];
    const calls: unknown[] = [];
    const handler = createPassagePublishHandler({
      db: fakeDb,
      outbox: {
        append: async (_trx: Trx, event: EventEnvelope) => {
          events.push(event);
        },
      } as OutboxWriter,
      service: {
        publishVersion: async (input) => {
          calls.push(input);
        },
      },
    });
    await handler.handle(step);
    expect(calls).toEqual([{ versionId: 42, actorId: 0 }]);
    expect(events.map((event) => event.event_type)).toEqual(["pipeline.step.completed"]);
    expect(events[0]!.aggregate_type).toBe("pipeline_step");
    expect(events[0]!.aggregate_id).toBe("13");
    expect(events[0]!.payload).toMatchObject({
      run_id: "7",
      step_id: "13",
      step_no: 3,
      plugin: "passage.publish",
      plugin_version: "1.0.0",
    });
  });

  it("emits step.failed when publishVersion throws", async () => {
    const events: EventEnvelope[] = [];
    const handler = createPassagePublishHandler({
      db: fakeDb,
      outbox: {
        append: async (_trx: Trx, event: EventEnvelope) => {
          events.push(event);
        },
      } as OutboxWriter,
      service: {
        publishVersion: async () => {
          throw new Error("version_not_indexed");
        },
      },
    });
    await handler.handle(step);
    expect(events.map((event) => event.event_type)).toEqual(["pipeline.step.failed"]);
    expect(events[0]!.payload).toMatchObject({
      error: "version_not_indexed",
      retryable: false,
    });
  });
});
