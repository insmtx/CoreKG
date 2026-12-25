import { describe, expect, it } from "vitest";
import { ConsumerRegistry, type Db } from "@corekg/framework";
import { createWorkerComponents } from "../src/handlers.js";

const fakeDb = { transaction: () => ({ execute: async () => undefined }) } as unknown as Db;

const pluginKeys = (components: ReturnType<typeof createWorkerComponents>): string[] =>
  components.plugins.list().map((manifest) => `${manifest.key}@${manifest.version}`).sort();

describe("worker pipeline assembly", () => {
  it("registers the four built-in plugins", () => {
    const components = createWorkerComponents(fakeDb, {});
    expect(pluginKeys(components)).toEqual([
      "excel.publish@1.0.0",
      "parser-router@1.0.0",
      "passage.index@1.0.0",
      "passage.publish@1.0.0",
    ]);
    expect(components.catalog.list().map((manifest) => manifest.key).sort()).toEqual([
      "document.excel",
      "document.qa",
      "document.tags",
      "excel.publish",
      "parser-router",
      "parser.audio",
      "parser.doc",
      "parser.docx",
      "parser.excel",
      "parser.html",
      "parser.image",
      "parser.mineru",
      "parser.plaintext",
      "parser.ppt",
      "parser.pptx",
      "parser.video",
      "parser.xls",
      "passage.index",
      "passage.publish",
      "retrieval.lexicon",
      "retriever.es",
      "semantic.graph",
      "source.api",
      "source.business_record",
      "source.confluence",
      "source.database",
      "source.file",
      "source.gmail",
      "source.google_drive",
      "source.manual",
      "source.slack",
      "source.web",
    ]);
    expect(components.handlers["document.index"]).toBeTypeOf("function");
    expect(components.handlers["document.parse_excel"]).toBeTypeOf("function");
    expect(components.handlers["document.parse_document"]).toBeTypeOf("function");
    expect(components.handlers["storage_cleanup"]).toBeTypeOf("function");
    expect(components.handlers["memory_extract"]).toBeTypeOf("function");
    expect(components.handlers["memory_compaction"]).toBeTypeOf("function");
    expect(components.handlers["memory_reembed"]).toBeTypeOf("function");
  });

  it("always enables the starter and pipeline consumers", () => {
    const components = createWorkerComponents(fakeDb, {});
    expect(components.pipelineStarter).toBeDefined();
    expect(components.orchestrator).toBeDefined();
    expect(components.externalOperations).toBeDefined();
    const consumers = new ConsumerRegistry();
    components.registerConsumers(consumers);
    expect(consumers.consumersFor("document.parsed")).toEqual([]);
    expect(consumers.consumersFor("document.deleted").map((item) => item.consumer)).toEqual([
      "passage-invalidate",
    ]);
    expect(consumers.consumersFor("pipeline.step.requested").map((item) => item.consumer)).toEqual([
      "pipeline-dispatcher",
    ]);
    expect(consumers.consumersFor("pipeline.step.completed").map((item) => item.consumer)).toEqual([
      "pipeline-orchestrator",
    ]);
    expect(consumers.consumersFor("pipeline.step.failed").map((item) => item.consumer)).toEqual([
      "pipeline-orchestrator",
    ]);
    expect(consumers.consumersFor("passage.created").map((item) => item.consumer)).toEqual([
      "extraction",
    ]);
  });

  it("drops step events with a non-positive-integer step_no before touching the orchestrator", async () => {
    const queries: unknown[] = [];
    const executor = {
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
      executeQuery: async (query: unknown) => {
        queries.push(query);
        return { rows: [], numAffectedRows: 0n };
      },
    };
    const recordingDb = {
      getExecutor: () => executor,
      transaction: () => ({
        execute: async <T>(fn: (trx: unknown) => Promise<T>) => fn(executor),
      }),
    } as unknown as Db;
    const components = createWorkerComponents(recordingDb, {});
    const consumers = new ConsumerRegistry();
    components.registerConsumers(consumers);

    const completed = consumers.consumersFor("pipeline.step.completed")[0]!.handler;
    const failed = consumers.consumersFor("pipeline.step.failed")[0]!.handler;
    const envelope = (payload: Record<string, unknown>): Parameters<typeof completed>[0] =>
      ({
        event_id: "e1",
        event_type: "pipeline.step.completed",
        event_version: 1,
        aggregate_type: "pipeline_step",
        aggregate_id: "10",
        aggregate_version: 1,
        org_id: "1",
        namespace_id: "2",
        occurred_at: new Date().toISOString(),
        trace_id: "t1",
        payload,
      }) as Parameters<typeof completed>[0];

    for (const stepNo of [undefined, 0, -1, 1.5, "bogus", NaN]) {
      await completed(envelope({ run_id: "1", step_id: "10", step_no: stepNo, attempt_no: 1, artifacts: [] }));
      await failed(envelope({ run_id: "1", step_id: "10", step_no: stepNo, attempt_no: 1, error: "boom" }));
    }
    expect(queries).toEqual([]);

    // A valid step_no reaches the orchestrator (which reads the run).
    await completed(envelope({ run_id: "1", step_id: "10", step_no: 1, attempt_no: 1, artifacts: [] }));
    expect(queries.length).toBeGreaterThan(0);
  });

  it("excludes retired stage and non-stage manifests from the catalog", () => {
    const components = createWorkerComponents(fakeDb, {});
    const keys = components.catalog.list().map((manifest) => manifest.key);
    for (const retired of [
      "processing.workflow",
      "transform.multimodal",
      "transform.asr",
      "chunker.v1",
      "chunker.v2",
      "chunker.v3",
      "chunker.heading-v1",
      "chunker.window-v1",
    ]) {
      expect(keys).not.toContain(retired);
    }
  });
});
