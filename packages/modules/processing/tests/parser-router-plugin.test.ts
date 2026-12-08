import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import type {
  Db,
  JobQueue,
  ObjectStoragePort,
  OutboxWriter,
  StepRequest,
} from "@corekg/framework";
import {
  ParseService,
  createParserRouterHandler,
  parserRouterManifest,
  type ParseJob,
  type ProcessingRepository,
  type StepVersionLookup,
  type VersionContext,
} from "../src/index.js";

type ParseInput = Parameters<ParseService["enqueue"]>[0];

const versionOf = (overrides: Partial<VersionContext> = {}): VersionContext => ({
  versionId: 7,
  orgId: 10,
  spaceId: 20,
  documentId: 42,
  documentPublicId: "doc",
  versionNo: 1,
  storageUri: "file:///docs/report.pdf",
  mimeType: "application/pdf",
  parseStatus: "uploaded",
  fileName: "report.pdf",
  ...overrides,
});

const stepOf = (overrides: Partial<StepRequest> = {}): StepRequest => ({
  runId: 3,
  stepId: 9,
  stepNo: 1,
  orgId: 10,
  spaceId: 20,
  kind: "parser",
  plugin: "parser-router",
  pluginVersion: "1.0.0",
  config: {},
  inputs: [],
  ...overrides,
});

function harness(options: {
  version?: VersionContext | undefined;
  enqueueResult?: { enqueued: boolean };
} = {}) {
  const calls: ParseInput[] = [];
  const events: EventEnvelope[] = [];
  const lookup: StepVersionLookup = {
    versionForRun: async () => (options.version === undefined ? undefined : options.version),
  };
  const db = {
    transaction: () => ({ execute: async (fn: (trx: unknown) => Promise<unknown>) => fn({}) }),
  } as unknown as Db;
  const outbox: OutboxWriter = {
    append: async (_trx, event) => {
      events.push(event);
    },
  };
  const handler = createParserRouterHandler({
    lookup,
    parse: {
      enqueue: async (input) => {
        calls.push(input);
        return options.enqueueResult ?? { enqueued: true };
      },
    },
    db,
    outbox,
  });
  return { handler, calls, events };
}

describe("parser-router manifest", () => {
  it("is a parser for both text and excel content", () => {
    expect(parserRouterManifest).toMatchObject({
      name: "parser-router",
      version: "1.0.0",
      kind: "parser",
      inputs: ["source"],
      outputs: ["ir"],
      supports: ["text", "excel"],
    });
  });
});

describe("parser-router handler", () => {
  it("routes a pdf to mineru and carries the step coordinates", async () => {
    const { handler, calls, events } = harness({ version: versionOf() });

    await handler.handle(stepOf());

    expect(events).toEqual([]);
    expect(calls).toEqual([
      {
        versionId: 7,
        orgId: 10,
        spaceId: 20,
        mimeType: "application/pdf",
        fileName: "report.pdf",
        runId: 3,
        stepId: 9,
        stepNo: 1,
        parser: "mineru",
      },
    ]);
  });

  it("routes text/plain to the plaintext parser", async () => {
    const { handler, calls } = harness({
      version: versionOf({ mimeType: "text/plain", fileName: "notes.txt" }),
    });

    await handler.handle(stepOf());

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ parser: "plaintext", runId: 3, stepId: 9, stepNo: 1 });
  });

  it("routes text/csv to the excel parser", async () => {
    const { handler, calls } = harness({
      version: versionOf({ mimeType: "text/csv", fileName: "rows.csv" }),
    });

    await handler.handle(stepOf());

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ parser: "excel", runId: 3, stepId: 9, stepNo: 1 });
  });

  it("emits step.failed without throwing or enqueueing on an unsupported mime", async () => {
    const { handler, calls, events } = harness({
      version: versionOf({ mimeType: "application/msword", fileName: "word.doc" }),
    });

    await expect(handler.handle(stepOf())).resolves.toBeUndefined();

    expect(calls).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "pipeline.step.failed",
      aggregate_type: "pipeline_step",
      aggregate_id: "9",
      aggregate_version: 1,
      org_id: "10",
      space_id: "20",
      payload: {
        run_id: "3",
        step_no: 1,
        error: "unsupported application/msword",
        retryable: false,
      },
    });
  });

  it("emits step.failed when the route is not in the configured chain", async () => {
    const { handler, calls, events } = harness({
      version: versionOf({ mimeType: "text/plain", fileName: "notes.txt" }),
    });

    await handler.handle(stepOf({ config: { chain: ["mineru"] } }));

    expect(calls).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "pipeline.step.failed",
      payload: { error: "parser plaintext not in chain", retryable: false },
    });
  });

  it("allows a route listed in the chain", async () => {
    const { handler, calls, events } = harness({
      version: versionOf({ mimeType: "text/plain", fileName: "notes.txt" }),
    });

    await handler.handle(stepOf({ config: { chain: ["plaintext", "excel"] } }));

    expect(events).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("emits step.failed when the run has no version", async () => {
    const { handler, calls, events } = harness({ version: undefined });

    await expect(handler.handle(stepOf())).resolves.toBeUndefined();

    expect(calls).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "pipeline.step.failed",
      payload: { error: "version_not_found", retryable: false },
    });
  });
});

const irOf = (versionId: number): unknown => ({
  ir_version: "1.0",
  document_version_id: versionId,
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

function parseHarness(payload: ParseJob["payload"]) {
  const events: EventEnvelope[] = [];
  const trxes: unknown[] = [];
  const version = versionOf();
  const job: ParseJob = { id: 1, publicId: "task-1", workerId: "w1", status: "running", payload };
  const db = {
    transaction: () => ({ execute: async (fn: (trx: object) => Promise<unknown>) => fn({}) }),
  } as unknown as Db;
  const outbox: OutboxWriter = {
    append: async (trx, event) => {
      trxes.push(trx);
      events.push(event);
    },
  };
  const repository = {
    findVersion: async () => version,
    findJob: async () => job,
    markParsed: async () => {},
    markFailed: async () => {},
    markExcelParsed: async () => {},
  } as unknown as ProcessingRepository;
  const jobs = {
    succeed: async () => {},
    fail: async () => {},
  } as unknown as JobQueue;
  const storage = {
    put: async () => ({ uri: "file:///ir.json" }),
  } as unknown as ObjectStoragePort;
  const service = new ParseService({
    db,
    jobs,
    storage,
    repository,
    internalBaseUrl: "http://corekg:8080",
    outbox,
  });
  return { service, events, trxes, version };
}

describe("parse service step events", () => {
  it("appends pipeline.step.completed next to document.parsed in the same transaction", async () => {
    const { service, events, trxes } = parseHarness({
      documentVersionId: 7,
      parser: "mineru",
      runId: 3,
      stepId: 9,
      stepNo: 1,
    });

    await service.complete("task-1", "w1", irOf(7));

    expect(events.map((event) => event.event_type)).toEqual([
      "document.parsed",
      "pipeline.step.completed",
    ]);
    expect(events[1]).toMatchObject({
      event_type: "pipeline.step.completed",
      aggregate_type: "pipeline_step",
      aggregate_id: "9",
      aggregate_version: 1,
      org_id: "10",
      space_id: "20",
      payload: { run_id: "3", step_no: 1, outputs: {} },
    });
    expect(trxes[0]).toBe(trxes[1]);
  });

  it("appends pipeline.step.failed next to document.parsed_failed", async () => {
    const { service, events, trxes } = parseHarness({
      documentVersionId: 7,
      parser: "mineru",
      runId: 3,
      stepId: 9,
      stepNo: 1,
    });

    await service.fail("task-1", "w1", "mineru timeout");

    expect(events.map((event) => event.event_type)).toEqual([
      "document.parsed_failed",
      "pipeline.step.failed",
    ]);
    expect(events[1]).toMatchObject({
      event_type: "pipeline.step.failed",
      aggregate_type: "pipeline_step",
      aggregate_id: "9",
      payload: {
        run_id: "3",
        step_no: 1,
        error: "mineru timeout",
        retryable: false,
      },
    });
    expect(trxes[0]).toBe(trxes[1]);
  });

  it("keeps document events alone for a job without step coordinates", async () => {
    const { service, events } = parseHarness({ documentVersionId: 7, parser: "mineru" });

    await service.complete("task-1", "w1", irOf(7));

    expect(events.map((event) => event.event_type)).toEqual(["document.parsed"]);
  });
});
