export type PluginKind = "source" | "parser" | "transform" | "index" | "publisher";

export interface PluginManifest {
  name: string;
  version: string;
  kind: PluginKind;
  /** v1 承载 Zod schema；JSON Schema 导出后置。 */
  configSchema: unknown;
  inputs: string[];
  outputs: string[];
  supports: Array<"text" | "excel">;
}

export interface StepRequest {
  runId: number;
  stepId: number;
  stepNo: number;
  orgId: number;
  spaceId: number;
  kind: PluginKind;
  plugin: string;
  pluginVersion: string;
  config: unknown;
  /** 可序列化的 artifact 引用（对象存储 URI 或表键）。 */
  inputs: string[];
}

export interface PluginHandler {
  handle(step: StepRequest): Promise<void>;
}

export interface PluginRegistry {
  register(manifest: PluginManifest, handler: PluginHandler): void;
  get(nameAtVersion: string): { manifest: PluginManifest; handler: PluginHandler } | undefined;
  list(): readonly PluginManifest[];
}
