import type { PluginHandler, PluginManifest, StepRequest } from "./types.js";

export interface PluginHost {
  execute(manifest: PluginManifest, handler: PluginHandler, step: StepRequest): Promise<void>;
}

export class InProcessPluginHost implements PluginHost {
  async execute(
    _manifest: PluginManifest,
    handler: PluginHandler,
    step: StepRequest,
  ): Promise<void> {
    await handler.handle(step);
  }
}
