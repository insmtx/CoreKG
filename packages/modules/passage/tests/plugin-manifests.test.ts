import { describe, expect, it } from "vitest";
import { ARTIFACTS, type EventEnvelope } from "@corekg/contracts";
import type { Db, OutboxWriter, StepRequest } from "@corekg/framework";
import type { Trx } from "../src/application/ports.js";
import {
  EXCEL_PUBLISH_VERSION,
  createExcelPublishHandler,
  excelPublishManifest,
} from "../src/plugins/excel-publish-plugin.js";
import { passageIndexManifest } from "../src/plugins/index-plugin.js";
import { passagePublishManifest } from "../src/plugins/publish-plugin.js";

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

const excelStep: StepRequest = {
  runId: "7",
  stepId: "14",
  stepNo: 2,
  orgId: 1,
  namespaceId: 2,
  kind: "publisher",
  plugin: "excel.publish",
  pluginVersion: "1.0.0",
  config: {},
  inputs: { document_version_id: "42" },
};

describe("built-in stage manifests", () => {
  it("declares passage.index with ir input and passages output", () => {
    expect(passageIndexManifest).toMatchObject({
      key: "passage.index",
      version: "1.0.0",
      kinds: ["index"],
      stage: true,
      supports: ["text"],
      inputs: [ARTIFACTS.ir],
      outputs: [ARTIFACTS.passages],
    });
  });

  it("declares passage.publish as a text publisher", () => {
    expect(passagePublishManifest).toMatchObject({
      key: "passage.publish",
      version: "1.0.0",
      kinds: ["publisher"],
      stage: true,
      supports: ["text"],
      inputs: [ARTIFACTS.documentVersion, ARTIFACTS.passages],
      outputs: [ARTIFACTS.publishedVersion],
    });
  });

  it("declares excel.publish as an excel publisher", () => {
    expect(excelPublishManifest).toMatchObject({
      key: "excel.publish",
      version: "1.0.0",
      kinds: ["publisher"],
      stage: true,
      supports: ["excel"],
      inputs: [ARTIFACTS.documentVersion, ARTIFACTS.ir],
      outputs: [ARTIFACTS.publishedVersion],
    });
    expect(excelPublishManifest.configSchema.safeParse({}).success).toBe(true);
    expect(excelPublishManifest.configSchema.safeParse({ extra: true }).success).toBe(false);
  });
});

describe("excel.publish plugin", () => {
  it("publishes through PassageService and emits step.completed", async () => {
    const events: EventEnvelope[] = [];
    const calls: unknown[] = [];
    const handler = createExcelPublishHandler({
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
    await handler.handle(excelStep);
    expect(calls).toEqual([{ versionId: 42, actorId: 0 }]);
    expect(events.map((event) => event.event_type)).toEqual(["pipeline.step.completed"]);
    expect(events[0]!.payload).toMatchObject({
      run_id: "7",
      step_id: "14",
      step_no: 2,
      plugin: "excel.publish",
      plugin_version: EXCEL_PUBLISH_VERSION,
    });
  });

  it("emits step.failed when publishVersion throws", async () => {
    const events: EventEnvelope[] = [];
    const handler = createExcelPublishHandler({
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
    await handler.handle(excelStep);
    expect(events.map((event) => event.event_type)).toEqual(["pipeline.step.failed"]);
    expect(events[0]!.payload).toMatchObject({
      error: "version_not_indexed",
      retryable: false,
    });
  });
});
