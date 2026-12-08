import { describe, expect, it } from "vitest";
import { ConsumerRegistry } from "@corekg/framework";
import type { PipelineOrchestrator } from "@corekg/pipeline";
import { buildPipelineRegistry, registerPipelineConsumers } from "../src/pipeline-assembly.js";

describe("pipeline assembly", () => {
  it("registers the three built-in manifests", () => {
    const registry = buildPipelineRegistry();
    expect(registry.list().map((manifest) => manifest.name)).toEqual(
      expect.arrayContaining(["parser-router", "passage.index", "document.publish"]),
    );
    for (const key of ["parser-router@1.0.0", "passage.index@1.0.0", "document.publish@1.0.0"]) {
      expect(registry.get(key)).toBeDefined();
    }
  });

  it("registers no consumers when the pipeline flag is off", () => {
    const consumers = new ConsumerRegistry();
    registerPipelineConsumers({
      enabled: false,
      consumers,
      plugins: buildPipelineRegistry(),
      orchestrator: {} as unknown as PipelineOrchestrator,
    });
    expect(consumers.size).toBe(0);
  });

  it("registers dispatcher and orchestrator consumers when enabled", () => {
    const consumers = new ConsumerRegistry();
    registerPipelineConsumers({
      enabled: true,
      consumers,
      plugins: buildPipelineRegistry(),
      orchestrator: {} as unknown as PipelineOrchestrator,
    });
    expect(consumers.consumersFor("pipeline.step.requested")).toHaveLength(1);
    expect(consumers.consumersFor("pipeline.step.completed")).toHaveLength(1);
    expect(consumers.consumersFor("pipeline.step.failed")).toHaveLength(1);
  });
});
