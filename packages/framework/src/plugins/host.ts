import type { PluginHandler, PluginManifest, PluginStepResult, StepRequest } from "./types.js";

export interface PluginHost {
  execute(
    manifest: PluginManifest,
    handler: PluginHandler,
    step: StepRequest,
  ): Promise<PluginStepResult>;
}

export class InProcessPluginHost implements PluginHost {
  async execute(
    _manifest: PluginManifest,
    handler: PluginHandler,
    step: StepRequest,
  ): Promise<PluginStepResult> {
    return handler.handle(step);
  }
}
