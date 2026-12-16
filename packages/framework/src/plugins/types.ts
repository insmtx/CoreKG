import type { ZodType } from "zod";

export type PluginKind =
  | "source"
  | "parser"
  | "transform"
  | "index"
  | "publisher"
  | "capability";

export type PluginUiEntry =
  | "database"
  | "workflows"
  | "tags"
  | "lexicon"
  | "excel"
  | "qa"
  | "graph";

export interface PluginManifest {
  key: string;
  version: string;
  kinds: PluginKind[];
  configSchema: ZodType;
  inputs: string[];
  outputs: string[];
  supports?: Array<"text" | "excel">;
  resourceTypes?: string[];
  ui?: { entry?: PluginUiEntry; settingsPage?: string };
  secretRefs?: string[];
  defaultEnabled?: boolean;
}

export interface StepRequest {
  runId: string;
  stepId: string;
  stepNo: number;
  orgId: number;
  namespaceId: number;
  kind: PluginKind;
  plugin: string;
  pluginVersion: string;
  config: unknown;
  inputs: unknown;
}

export interface PluginHandler {
  handle(step: StepRequest): Promise<void>;
}
