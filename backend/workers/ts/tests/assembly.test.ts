import { describe, expect, it } from "vitest";
import { ConsumerRegistry, type Db } from "@corekg/framework";
import { createWorkerComponents } from "../src/handlers.js";

const fakeDb = { transaction: () => ({ execute: async () => undefined }) } as unknown as Db;

const pluginKeys = (components: ReturnType<typeof createWorkerComponents>): string[] =>
  components.plugins.list().map((manifest) => `${manifest.key}@${manifest.version}`).sort();

describe("worker pipeline assembly", () => {
  it("registers the three built-in plugins", () => {
    const components = createWorkerComponents(fakeDb, { PIPELINE_ENABLED: "true" });
    expect(pluginKeys(components)).toEqual([
      "parser-router@1.0.0",
      "passage.index@1.0.0",
      "passage.publish@1.0.0",
    ]);
    expect(components.catalog.list().map((manifest) => manifest.key).sort()).toEqual([
      "chunker.heading-v1",
      "chunker.v1",
      "chunker.v2",
      "chunker.v3",
      "chunker.window-v1",
      "document.excel",
      "document.qa",
      "document.tags",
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
      "processing.workflow",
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
      "transform.asr",
      "transform.multimodal",
    ]);
    expect(components.handlers["document.index"]).toBeTypeOf("function");
    expect(components.handlers["document.parse_excel"]).toBeTypeOf("function");
    expect(components.handlers["document.parse_document"]).toBeTypeOf("function");
    expect(components.handlers["storage_cleanup"]).toBeTypeOf("function");
    expect(components.handlers["memory_extract"]).toBeTypeOf("function");
    expect(components.handlers["memory_compaction"]).toBeTypeOf("function");
    expect(components.handlers["memory_reembed"]).toBeTypeOf("function");
  });

  it("enables the starter and pipeline consumers when PIPELINE_ENABLED=true", () => {
    const components = createWorkerComponents(fakeDb, { PIPELINE_ENABLED: "true" });
    expect(components.pipelineEnabled).toBe(true);
    expect(components.pipelineStarter).toBeDefined();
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

  it("keeps the legacy path when PIPELINE_ENABLED is off", () => {
    const components = createWorkerComponents(fakeDb, {});
    expect(components.pipelineEnabled).toBe(false);
    expect(components.pipelineStarter).toBeUndefined();
    const consumers = new ConsumerRegistry();
    components.registerConsumers(consumers);
    expect(consumers.consumersFor("document.parsed").map((item) => item.consumer)).toEqual([
      "passage-index",
    ]);
    expect(consumers.consumersFor("pipeline.step.requested")).toEqual([]);
    expect(consumers.consumersFor("pipeline.step.completed")).toEqual([]);
    expect(consumers.consumersFor("passage.created").map((item) => item.consumer)).toEqual([
      "extraction",
    ]);
  });
});
