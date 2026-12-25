import { describe, expect, it } from "vitest";
import { ARTIFACTS, parseEvent, type EventEnvelope } from "@corekg/contracts";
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

const documentVersionArtifact = {
  key: "document_version",
  type: "corekg.document.version",
  schema_version: "1.0",
  cardinality: "one",
  value: { document_version_id: "42", document_id: "3", content_kind: "text", actor_id: 0 },
};

const stepOf = (config: unknown): StepRequest => ({
  runId: "7",
  stepId: "9",
  stepNo: 1,
  attemptNo: 1,
  orgId: 1,
  namespaceId: 2,
  kind: "parser",
  plugin: "parser-router",
  pluginVersion: "1.0.0",
  config,
  inputs: { document_version: documentVersionArtifact },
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
      repository: {
        findVersion: async () => versionOf("text/csv", "data.csv"),
        markUnsupported: async () => {},
      },
      enqueue: async (input) => {
        calls.push(input);
        return { enqueued: true, parser: "excel" };
      },
    });
    const result = await handler.handle(stepOf({ chain: ["excel"] }));
    expect(result).toEqual({ status: "accepted" });
    expect(calls).toEqual([
      expect.objectContaining({
        versionId: 42,
        mimeType: "text/csv",
        pipeline: { runId: "7", stepId: "9", stepNo: 1, attemptNo: 1, chain: ["excel"] },
      }),
    ]);
  });

  it("submits pdf through the parse queue route", async () => {
    const calls: unknown[] = [];
    const handler = createParserRouterHandler({
      repository: {
        findVersion: async () => versionOf("application/pdf", "report.pdf"),
        markUnsupported: async () => {},
      },
      enqueue: async (input) => {
        calls.push(input);
        return { enqueued: true, parser: "mineru" };
      },
    });
    const result = await handler.handle(stepOf({ chain: ["mineru", "plaintext"] }));
    expect(result).toEqual({ status: "accepted" });
    expect(calls).toEqual([
      expect.objectContaining({
        mimeType: "application/pdf",
        pipeline: expect.objectContaining({
          runId: "7",
          stepId: "9",
          stepNo: 1,
          attemptNo: 1,
        }),
      }),
    ]);
  });

  it("submits docx and html through the chain without parser plugin gates", async () => {
    const calls: unknown[] = [];
    const handler = createParserRouterHandler({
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

    const html = createParserRouterHandler({
      repository: {
        findVersion: async () => versionOf("text/html", "page.html"),
        markUnsupported: async () => {},
      },
      enqueue: async (input) => {
        calls.push(input);
        return { enqueued: true, parser: "html" };
      },
    });
    await html.handle(stepOf({ chain: ["html"] }));
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(
      expect.objectContaining({ pipeline: expect.objectContaining({ chain: ["html"] }) }),
    );
  });

  it("still accepts legacy flat inputs", async () => {
    const calls: unknown[] = [];
    const handler = createParserRouterHandler({
      repository: {
        findVersion: async () => versionOf("text/plain", "notes.txt"),
        markUnsupported: async () => {},
      },
      enqueue: async (input) => {
        calls.push(input);
        return { enqueued: true, parser: "plaintext" };
      },
    });
    const result = await handler.handle({
      ...stepOf({ chain: ["plaintext"] }),
      inputs: { document_version_id: "42" },
    });
    expect(result).toEqual({ status: "accepted" });
    expect(calls).toHaveLength(1);
  });

  it("rejects with unsupported and marks the version when the chain misses the mime", async () => {
    const calls: unknown[] = [];
    const unsupported: Array<{ versionId: number; error: string }> = [];
    const handler = createParserRouterHandler({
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
    await expect(handler.handle(stepOf({ chain: ["plaintext"] }))).rejects.toMatchObject({
      code: "unsupported parser for chain: mineru",
    });
    expect(calls).toEqual([]);
    expect(unsupported).toEqual([
      { versionId: 42, error: "unsupported parser for chain: mineru" },
    ]);
  });

  it("rejects invalid config, missing version input and unknown versions with AppError codes", async () => {
    const repository = {
      findVersion: async () => versionOf("text/plain", "notes.txt"),
      markUnsupported: async () => {},
    };
    const enqueue = async () => ({ enqueued: true });
    const handler = createParserRouterHandler({ repository, enqueue });
    await expect(handler.handle(stepOf({ chain: [] }))).rejects.toMatchObject({
      code: "invalid_parser_config",
    });
    await expect(
      handler.handle({ ...stepOf({ chain: ["plaintext"] }), inputs: {} }),
    ).rejects.toMatchObject({ code: "document_version_required" });
    const missing = createParserRouterHandler({
      repository: { findVersion: async () => undefined, markUnsupported: async () => {} },
      enqueue,
    });
    await expect(missing.handle(stepOf({ chain: ["plaintext"] }))).rejects.toMatchObject({
      code: "version_not_found",
    });
  });

  it("marks unsupported and rejects when enqueue reports an error", async () => {
    const unsupported: Array<{ versionId: number; error: string }> = [];
    const handler = createParserRouterHandler({
      repository: {
        findVersion: async () => versionOf("text/plain", "notes.txt"),
        markUnsupported: async (versionId, error) => {
          unsupported.push({ versionId, error });
        },
      },
      enqueue: async () => ({ enqueued: false, error: "parse_queue_unavailable" }),
    });
    await expect(handler.handle(stepOf({ chain: ["plaintext"] }))).rejects.toMatchObject({
      code: "parse_queue_unavailable",
    });
    expect(unsupported).toEqual([{ versionId: 42, error: "parse_queue_unavailable" }]);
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
        attemptNo: 2,
        chain: ["plaintext"],
      },
    });
    expect(result).toEqual({ enqueued: true, parser: "plaintext" });
    expect(submitted[0]).toMatchObject({
      queue: "parse",
      jobType: "document.parse",
      idempotencyKey: "parse:7:1:2",
      payload: {
        documentVersionId: 42,
        parser: "plaintext",
        runId: "7",
        stepId: "9",
        stepNo: 1,
        attemptNo: 2,
      },
    });
  });

  it("rejects enqueue without a positive attemptNo", async () => {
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
    for (const attemptNo of [undefined, 0, -1, 1.5, "2", true]) {
      await expect(
        service.enqueue({
          orgId: 1,
          namespaceId: 2,
          versionId: 42,
          mimeType: "text/plain",
          fileName: "notes.txt",
          pipeline: {
            runId: "7",
            stepId: "9",
            stepNo: 1,
            attemptNo: attemptNo as number,
          },
        }),
      ).rejects.toMatchObject({
        status: 400,
        code: "invalid_argument",
        message: "attempt_no_required",
      });
    }
    expect(submitted).toEqual([]);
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
      pipeline: { runId: "7", stepId: "9", stepNo: 1, attemptNo: 1 },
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
        attemptNo: 2,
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
      externalOperations: { execute: async (_input, action) => action() },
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
    const parsed = events[0]!;
    expect(parsed.payload).not.toHaveProperty("reparse");
    expect(() => parseEvent(parsed)).not.toThrow();
    const completed = events[1]!;
    expect(completed.aggregate_type).toBe("pipeline_step");
    expect(completed.aggregate_id).toBe("9");
    expect(completed.payload).toMatchObject({
      run_id: "7",
      step_id: "9",
      step_no: 1,
      attempt_no: 2,
      plugin: "parser-router",
      plugin_version: "1.0.0",
      artifacts: [
        {
          key: "ir",
          type: "corekg.document.ir",
          schema_version: "1.0",
          cardinality: "one",
          value: {
            ir_uri: expect.stringMatching(/ir\.json$/),
            ir_version: "1.0",
            parser: "excel",
            version_id: "42",
            document_version_id: "42",
            kind: "excel",
            sheets: [{ id: "11", name: "data" }],
          },
        },
      ],
    });
    expect(completed.payload).not.toHaveProperty("outputs");
    expect(() => parseEvent(completed)).not.toThrow();
  });

  it("emits a typed ir artifact and attempt_no on complete", async () => {
    const events: EventEnvelope[] = [];
    const job: ParseJob = {
      id: 6,
      publicId: "task2",
      workerId: "worker",
      status: "running",
      attempts: 1,
      maxAttempts: 3,
      payload: {
        documentVersionId: 42,
        parser: "plaintext",
        runId: "7",
        stepId: "9",
        stepNo: 1,
        attemptNo: 3,
      },
    };
    const service = new ParseService({
      db: fakeDb,
      jobs: { succeed: async () => {}, fail: async () => {} } as never,
      storage: {
        put: async ({ key }: { key: string }) => ({ uri: `local://${key}` }),
      } as never,
      repository: {
        findJob: async () => job,
        findVersion: async () => ({
          ...versionOf("application/pdf", "report.pdf"),
          parseStatus: "uploaded",
        }),
        markParsed: async () => {},
      } as unknown as ProcessingRepository,
      internalBaseUrl: "http://corekg:8080",
      externalOperations: { execute: async (_input, action) => action() },
      outbox: {
        append: async (_trx: Trx, event: EventEnvelope) => {
          events.push(event);
        },
      },
    });
    await service.complete("task2", "worker", {
      ir_version: "1.0",
      document_version_id: 42,
      metadata: {
        title: "Report",
        language: "zh-CN",
        page_count: 1,
        parser: "mineru",
        parser_version: "2.1.0",
        partial: false,
      },
      blocks: [
        {
          id: "b1",
          order: 1,
          type: "paragraph",
          text: "hello",
          location: { page: 1, bbox: [0, 0, 10, 10] },
        },
      ],
    });
    expect(events.map((event) => event.event_type)).toEqual([
      "document.parsed",
      "pipeline.step.completed",
    ]);
    expect(events[0]!.payload).not.toHaveProperty("reparse");
    const completed = events[1]!;
    expect(completed.payload).toMatchObject({
      run_id: "7",
      step_id: "9",
      step_no: 1,
      attempt_no: 3,
      plugin: "parser-router",
      plugin_version: "1.0.0",
      artifacts: [
        {
          key: "ir",
          type: "corekg.document.ir",
          schema_version: "1.0",
          cardinality: "one",
          value: {
            ir_uri: expect.stringMatching(/ir\.json$/),
            ir_version: "1.0",
            parser: "mineru",
            version_id: "42",
            document_version_id: "42",
            block_count: 1,
          },
        },
      ],
    });
    expect(completed.payload).not.toHaveProperty("outputs");
    expect(() => parseEvent(events[0]!)).not.toThrow();
    expect(() => parseEvent(completed)).not.toThrow();
  });

  it("emits attempt-aware step.failed only on the terminal parse attempt", async () => {
    const events: EventEnvelope[] = [];
    const failed: number[] = [];
    const job: ParseJob = {
      id: 7,
      publicId: "task3",
      workerId: "worker",
      status: "running",
      attempts: 3,
      maxAttempts: 3,
      payload: {
        documentVersionId: 42,
        parser: "mineru",
        runId: "7",
        stepId: "9",
        stepNo: 1,
        attemptNo: 2,
      },
    };
    const service = new ParseService({
      db: fakeDb,
      jobs: {
        succeed: async () => {},
        fail: async (id: number) => {
          failed.push(id);
        },
        retry: async () => {},
      } as never,
      storage: {} as never,
      repository: {
        findJob: async () => job,
        findVersion: async () => ({
          ...versionOf("application/pdf", "report.pdf"),
          parseStatus: "parsing",
        }),
        markFailed: async () => {},
      } as unknown as ProcessingRepository,
      internalBaseUrl: "http://corekg:8080",
      outbox: {
        append: async (_trx: Trx, event: EventEnvelope) => {
          events.push(event);
        },
      },
    });
    await service.fail("task3", "worker", "mineru timeout");
    expect(failed).toEqual([7]);
    expect(events.map((event) => event.event_type)).toEqual([
      "document.parsed_failed",
      "pipeline.step.failed",
    ]);
    const stepFailed = events[1]!;
    expect(stepFailed.payload).toEqual({
      run_id: "7",
      step_id: "9",
      step_no: 1,
      attempt_no: 2,
      error: "mineru timeout",
      retryable: false,
    });
    expect(() => parseEvent(stepFailed)).not.toThrow();
  });
});
