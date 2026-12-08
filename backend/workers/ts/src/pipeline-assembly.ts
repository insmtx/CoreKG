import {
  createPluginRegistry,
  type ConsumerRegistry,
  type PluginHandler,
  type PluginRegistry,
} from "@corekg/framework";
import {
  type PipelineOrchestrator,
  registerPipelineDispatcher,
  type StepCompletedEvent,
  type StepFailedEvent,
} from "@corekg/pipeline";
import { parserRouterManifest } from "@corekg/processing";
import { passageIndexManifest } from "@corekg/passage";
import { documentPublishManifest } from "@corekg/document";

export interface PipelinePluginHandlers {
  parserRouter?: PluginHandler;
  passageIndex?: PluginHandler;
  documentPublish?: PluginHandler;
}

const notWired: PluginHandler = {
  handle: async () => {
    throw new Error("plugin handler not wired");
  },
};

/** Registers the three built-in manifests; missing handlers get a placeholder that throws. */
export function buildPipelineRegistry(
  handlers: PipelinePluginHandlers = {},
): PluginRegistry {
  const registry = createPluginRegistry();
  registry.register(parserRouterManifest, handlers.parserRouter ?? notWired);
  registry.register(passageIndexManifest, handlers.passageIndex ?? notWired);
  registry.register(documentPublishManifest, handlers.documentPublish ?? notWired);
  return registry;
}

export interface PipelineConsumerDeps {
  enabled: boolean;
  consumers: ConsumerRegistry;
  plugins: PluginRegistry;
  orchestrator: PipelineOrchestrator;
}

/** Registers dispatcher + orchestrator consumers only when enabled. */
export function registerPipelineConsumers(deps: PipelineConsumerDeps): void {
  if (!deps.enabled) return;
  registerPipelineDispatcher(deps.consumers, deps.plugins);
  deps.consumers.register("pipeline.step.completed", "pipeline-orchestrator", (event) =>
    deps.orchestrator.handleCompleted(event.payload as StepCompletedEvent),
  );
  deps.consumers.register("pipeline.step.failed", "pipeline-orchestrator", (event) =>
    deps.orchestrator.handleFailed(event.payload as StepFailedEvent),
  );
}
