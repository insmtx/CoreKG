export type PluginKind =
  | "source"
  | "parser"
  | "transform"
  | "index"
  | "publisher"
  | "capability";

export interface ProfilePluginRegistry {
  get(keyAtVersion: string):
    | {
        manifest: {
          kinds: readonly PluginKind[];
          supports?: readonly ("text" | "excel")[];
          configSchema: {
            safeParse(value: unknown): { success: boolean; error?: { message: string } };
          };
        };
      }
    | undefined;
}

export type ContentKind = "text" | "excel";

export interface StageSpec {
  kind: PluginKind;
  plugin: string;
  config: Record<string, unknown>;
  configHash?: string;
  inputRef?: unknown;
}

export interface ProcessingProfile {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  name: string;
  version: number;
  contentKind: ContentKind;
  stages: StageSpec[];
  isDefault: boolean;
  corpusGovernance?: unknown;
  status?: "active" | "archived";
}

function invalid(reason: string): Error {
  return new Error(`profile_invalid: ${reason}`);
}

/** Validates a profile's stages against registered plugin manifests. */
export function validateProfileStages(
  stages: StageSpec[],
  contentKind: ContentKind,
  registry: ProfilePluginRegistry,
): void {
  const parsers = stages.filter((stage) => stage.kind === "parser");
  const publishers = stages.filter((stage) => stage.kind === "publisher");
  const indexes = stages.filter((stage) => stage.kind === "index");

  if (parsers.length !== 1 || stages[0]?.kind !== "parser") {
    throw invalid("parser stage must be first and exactly one");
  }
  if (publishers.length !== 1 || stages[stages.length - 1]?.kind !== "publisher") {
    throw invalid("publisher stage must be last and exactly one");
  }
  if (indexes.length > 1) {
    throw invalid("at most one index stage is allowed");
  }
  for (const stage of stages) {
    const registered = registry.get(stage.plugin);
    if (registered === undefined) {
      throw invalid(`unknown plugin ${stage.plugin}`);
    }
    const { manifest } = registered;
    if (!manifest.kinds.includes(stage.kind)) {
      throw invalid(
        `kind mismatch for ${stage.plugin}: expected ${manifest.kinds.join(",")}, got ${stage.kind}`,
      );
    }
    if (manifest.supports?.includes(contentKind) !== true) {
      throw invalid(`supports check failed: plugin ${stage.plugin} does not support ${contentKind}`);
    }
    const parsed = manifest.configSchema.safeParse(stage.config);
    if (!parsed.success) {
      throw invalid(`invalid config for ${stage.plugin}: ${parsed.error?.message ?? "invalid"}`);
    }
  }

  if (
    contentKind === "excel" &&
    stages.some((stage) => stage.kind !== "parser" && stage.kind !== "publisher")
  ) {
    throw invalid("excel only supports parser and publisher stages");
  }
}
