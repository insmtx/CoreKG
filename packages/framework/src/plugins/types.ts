import type { ZodType } from "zod";

export type PluginKind =
  | "source"
  | "parser"
  | "transform"
  | "index"
  | "publisher"
  | "capability"
  | "retriever";

export type PluginUiEntry =
  | "database"
  | "workflows"
  | "tags"
  | "lexicon"
  | "excel"
  | "qa"
  | "graph"
  | "docs";

export type ParserExecution = "pipeline" | "excel" | "document";

export interface ParserPluginRouting {
  mimeTypes: string[];
  extensions: string[];
  execution: ParserExecution;
}

export type PluginImportFormat = "txt" | "csv" | "xlsx";

export interface PluginImportTarget {
  key: string;
  previewPath: string;
  bulkPath: string;
}

export interface PluginImportCapability {
  formats: PluginImportFormat[];
  maxFileBytes: number;
  maxTextChars: number;
  maxItems: number;
  targets: PluginImportTarget[];
}

export interface ArtifactContract {
  key: string;
  type: string;
  schemaVersion: string;
  required: boolean;
  cardinality: "one" | "many";
}

export interface PluginManifest {
  key: string;
  version: string;
  kinds: PluginKind[];
  configSchema: ZodType;
  inputs: ArtifactContract[];
  outputs: ArtifactContract[];
  supports?: Array<"text" | "excel">;
  /** Whether this plugin is eligible to run as a pipeline stage; no deployment claim. */
  stage?: boolean;
  resourceTypes?: string[];
  ui?: { entry?: PluginUiEntry; settingsPage?: string };
  secretRefs?: string[];
  defaultEnabled?: boolean;
  /** Present on concrete parser plugins selected by parser-router. */
  parser?: ParserPluginRouting;
  import?: PluginImportCapability;
}

/** Runtime artifact instance; the manifest contract uses camelCase schemaVersion. */
export interface StepArtifact {
  key: string;
  type: string;
  schema_version: string;
  cardinality: "one" | "many";
  value: unknown;
}

export type PluginStepResult =
  | { status: "completed"; artifacts: StepArtifact[] }
  | { status: "accepted" };

export interface StepRequest {
  runId: string;
  stepId: string;
  stepNo: number;
  attemptNo: number;
  orgId: number;
  namespaceId: number;
  kind: PluginKind;
  plugin: string;
  pluginVersion: string;
  config: unknown;
  inputs: unknown;
}

export interface PluginHandler {
  handle(step: StepRequest): Promise<PluginStepResult>;
}
