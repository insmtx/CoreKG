import { describe, expect, it } from "vitest";
import { ARTIFACTS, type EventEnvelope } from "@corekg/contracts";
import type { Db, StepRequest } from "@corekg/framework";
import { parserPluginManifests } from "../src/domain/parser-plugins.js";
import * as processing from "../src/index.js";
import { ParseService } from "../src/application/parse-service.js";
import type {
  ExcelImportPort,
  ParseJob,
  ProcessingRepository,
  Trx,
  VersionContext,
} from "../src/application/ports.js";
import {
  createParserRouterHandler,
  parserRouterManifest,
} from "../src/plugins/parser-router-plugin.js";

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

const versionOf = (mimeType: string, fileName: string): VersionContext => ({
  versionId: 42,
  orgId: 1,
  namespaceId: 2,
  documentId: 3,
  documentPublicId: "doc",
  versionNo: 1,
  storageUri: "file:///source",
  irUri: "",
  mimeType,
  parseStatus: "uploaded",
  fileName,
});

const stepOf = (config: unknown): StepRequest => ({
  runId: "7",
  stepId: "9",
  stepNo: 1,
  orgId: 1,
  namespaceId: 2,
  kind: "parser",
  plugin: "parser-router",
  pluginVersion: "1.0.0",
  config,
  inputs: { document_version_id: "42" },
});

describe("parser-router plugin", () => {
  it("declares a stage parser manifest with typed artifact contracts", () => {
    expect(parserRouterManifest.key).toBe("parser-router");
    expect(parserRouterManifest.kinds).toEqual(["parser"]);
    expect(parserRouterManifest.defaultEnabled).toBe(true);
    expect(parserRouterManifest.stage).toBe(true);
    expect(parserRouterManifest.inputs).toEqual([ARTIFACTS.documentVersion]);
    expect(parserRouterManifest.outputs).toEqual([ARTIFACTS.ir]);
    expect(parserRouterManifest.supports).toEqual(["text", "excel"]);
    expect(parserRouterManifest.configSchema.safeParse({ chain: [] }).success).toBe(false);
    expect(
      parserRouterManifest.configSchema.safeParse({ chain: ["mineru"], extra: true }).success,
    ).toBe(false);
    expect(parserRouterManifest.configSchema.safeParse({ chain: ["mineru"] }).success).toBe(true);
    for (const name of ["docx", "pptx", "html"]) {
      expect(parserRouterManifest.configSchema.safeParse({ chain: [name] }).success).toBe(true);
    }
    expect(parserRouterManifest.configSchema.safeParse({ chain: ["bogus"] }).success).toBe(false);
  });

  it("keeps parser.* routing manifests out of the stage catalog", () => {
    expect(parserPluginManifests.length).toBeGreaterThan(0);
    for (const manifest of parserPluginManifests) {
      expect(manifest.stage).not.toBe(true);
      expect(manifest.inputs).toEqual([ARTIFACTS.documentVersion]);
      expect(manifest.outputs).toEqual([ARTIFACTS.ir]);
    }
    expect("mediaTransformManifests" in processing).toBe(false);
    expect("multimodalTransformManifest" in processing).toBe(false);
    expect("asrTransformManifest" in processing).toBe(false);
  });

  it("submits csv through the excel route with pipeline metadata", async () => {
    const calls: unknown[] = [];
    const handler = createParserRouterHandler({
      db: fakeDb,
      outbox: { append: async () => {} },
      repository: {
        findVersion: async () => versionOf("text/csv", "data.csv"),
        markUnsupported: async () => {},
      },
      enqueue: async (input) => {
        calls.push(input);
        return { enqueued: true, parser: "excel" };
      },
    });
    await handler.handle(stepOf({ chain: ["excel"] }));
    expect(calls).toEqual([
      expect.objectContaining({
        versionId: 42,
        mimeType: "text/csv",
        pipeline: { runId: "7", stepId: "9", stepNo: 1, chain: ["excel"] },
      }),
    ]);
  });

  it("submits pdf through the parse queue route", async () => {
    const calls: unknown[] = [];
    const handler = createParserRouterHandler({
      db: fakeDb,
      outbox: { append: async () => {} },
      repository: {
        findVersion: async () => versionOf("application/pdf", "report.pdf"),
        markUnsupported: async () => {},
      },
      enqueue: async (input) => {
        calls.push(input);
        return { enqueued: true, parser: "mineru" };
      },
    });
    await handler.handle(stepOf({ chain: ["mineru", "plaintext"] }));
    expect(calls).toEqual([
      expect.objectContaining({
        mimeType: "application/pdf",
        pipeline: expect.objectContaining({ runId: "7", stepId: "9", stepNo: 1 }),
      }),
    ]);
  });

  it("submits docx through the chain and rejects when the parser plugin is disabled", async () => {
    const calls: unknown[] = [];
    const handler = createParserRouterHandler({
      db: fakeDb,
      outbox: { append: async () => {} },
      repository: {
        findVersion: async () =>
          versionOf(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "report.docx",
          ),
        markUnsupported: async () => {},
      },
      enqueue: async (input) => {
        calls.push(input);
        return { enqueued: true, parser: "docx" };
      },
    });
    await handler.handle(stepOf({ chain: ["docx", "plaintext"] }));
    expect(calls).toEqual([
      expect.objectContaining({
        pipeline: expect.objectContaining({ chain: ["docx", "plaintext"] }),
      }),
    ]);

    const events: EventEnvelope[] = [];
    const disabled = createParserRouterHandler({
      db: fakeDb,
      outbox: {
        append: async (_trx: Trx, event: EventEnvelope) => {
          events.push(event);
        },
      },
      repository: {
        findVersion: async () => versionOf("text/html", "page.html"),
        markUnsupported: async () => {},
      },
      gate: {
        isEnabled: async (_ns, key) => key !== "parser.html",
        isAnyEnabled: async () => false,
        requireEnabled: async () => {},
      },
      enqueue: async () => ({ enqueued: true, parser: "html" }),
    });
    await disabled.handle(stepOf({ chain: ["html"] }));
    expect(events[0]!.payload).toMatchObject({ error: "plugin_disabled:parser.html" });
  });

  it("emits pipeline.step.failed when the chain does not support the mime", async () => {
    const events: EventEnvelope[] = [];
    const calls: unknown[] = [];
    const unsupported: Array<{ versionId: number; error: string }> = [];
    const handler = createParserRouterHandler({
      db: fakeDb,
      outbox: {
        append: async (_trx: Trx, event: EventEnvelope) => {
          events.push(event);
        },
      },
      repository: {
        findVersion: async () => versionOf("application/pdf", "report.pdf"),
        markUnsupported: async (versionId, error) => {
          unsupported.push({ versionId, error });
        },
      },
      enqueue: async (input) => {
        calls.push(input);
        return { enqueued: true, parser: "mineru" };
      },
    });
    await handler.handle(stepOf({ chain: ["plaintext"] }));
    expect(calls).toEqual([]);
    expect(unsupported).toEqual([
      { versionId: 42, error: "unsupported parser for chain: mineru" },
    ]);
    expect(events.map((event) => event.event_type)).toEqual(["pipeline.step.failed"]);
    expect(events[0]!.aggregate_id).toBe("9");
    expect(events[0]!.payload).toMatchObject({ step_id: "9", step_no: 1, retryable: false });
  });

  it("uses pipeline idempotency key and payload metadata when enqueuing", async () => {
    const submitted: unknown[] = [];
    const service = new ParseService({
      db: fakeDb,
      jobs: {
        submit: async (input: unknown) => {
          submitted.push(input);
          return { created: true, job: {} };
        },
      } as never,
      storage: {} as never,
      repository: {
        findVersion: async () => versionOf("text/plain", "notes.txt"),
        markUnsupported: async () => {},
      } as unknown as ProcessingRepository,
      internalBaseUrl: "http://corekg:8080",
    });
    const result = await service.enqueue({
      orgId: 1,
      namespaceId: 2,
      versionId: 42,
      mimeType: "text/plain",
      fileName: "notes.txt",
      pipeline: {
        runId: "7",
        stepId: "9",
        stepNo: 1,
        chain: ["plaintext"],
      },
    });
    expect(result).toEqual({ enqueued: true, parser: "plaintext" });
    expect(submitted[0]).toMatchObject({
      queue: "parse",
      jobType: "document.parse",
      idempotencyKey: "parse:7:1",
      payload: { documentVersionId: 42, parser: "plaintext", runId: "7", stepId: "9", stepNo: 1 },
    });
  });

  it("routes docx to the TS parse_document queue", async () => {
    const submitted: unknown[] = [];
    const service = new ParseService({
      db: fakeDb,
      jobs: {
        submit: async (input: unknown) => {
          submitted.push(input);
          return { created: true, job: {} };
        },
      } as never,
      storage: {} as never,
      repository: {
        findVersion: async () =>
          versionOf(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "report.docx",
          ),
        markUnsupported: async () => {},
      } as unknown as ProcessingRepository,
      internalBaseUrl: "http://corekg:8080",
    });
    const result = await service.enqueue({
      orgId: 1,
      namespaceId: 2,
      versionId: 42,
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      fileName: "report.docx",
    });
    expect(result).toEqual({ enqueued: true, parser: "docx" });
    expect(submitted[0]).toMatchObject({
      queue: "parse_document",
      jobType: "document.parse_document",
      payload: { documentVersionId: 42, parser: "docx" },
    });
  });

  it("emits pipeline.step.completed on completeExcel", async () => {
    const events: EventEnvelope[] = [];
    const succeeded: number[] = [];
    const job: ParseJob = {
      id: 5,
      publicId: "task1",
      workerId: "worker",
      status: "running",
      attempts: 1,
      maxAttempts: 3,
      payload: {
        documentVersionId: 42,
        parser: "excel",
        runId: "7",
        stepId: "9",
        stepNo: 1,
      },
    };
    const service = new ParseService({
      db: fakeDb,
      jobs: {
        succeed: async (id: number) => {
          succeeded.push(id);
        },
        fail: async () => {},
      } as never,
      storage: {
        put: async ({ key }: { key: string }) => ({ uri: `local://${key}` }),
      } as never,
      repository: {
        findJob: async () => job,
        findVersion: async () => ({
          ...versionOf("text/csv", "data.csv"),
          parseStatus: "uploaded",
        }),
        markExcelParsed: async () => {},
      } as unknown as ProcessingRepository,
      internalBaseUrl: "http://corekg:8080",
      outbox: {
        append: async (_trx: Trx, event: EventEnvelope) => {
          events.push(event);
        },
      },
      excelImporter: {
        importSheets: async () => [{ id: 11, publicId: "sheet1", name: "data" }],
      } as ExcelImportPort,
    });
    await service.completeExcel("task1", "worker", []);
    expect(succeeded).toEqual([5]);
    expect(events.map((event) => event.event_type)).toEqual([
      "document.parsed",
      "pipeline.step.completed",
    ]);
    const completed = events[1]!;
    expect(completed.aggregate_type).toBe("pipeline_step");
    expect(completed.aggregate_id).toBe("9");
    expect(completed.payload).toMatchObject({
      run_id: "7",
      step_id: "9",
      step_no: 1,
      plugin: "parser-router",
      plugin_version: "1.0.0",
    });
  });
});
