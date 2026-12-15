import type { ZodType } from "zod";

export type PluginKind = "source" | "parser" | "transform" | "index" | "publisher";

export interface PluginManifest {
  name: string;
  version: string;
  kind: PluginKind;
  configSchema: ZodType;
  inputs: string[];
  outputs: string[];
  supports: Array<"text" | "excel">;
}

export interface StepRequest {
  runId: string;
  stepId: string;
  stepNo: number;
  orgId: number;
  namespaceId?: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  kind: PluginKind;
  plugin: string;
  pluginVersion: string;
  config: unknown;
  inputs: unknown;
}

export interface PluginHandler {
  handle(step: StepRequest): Promise<void>;
}
