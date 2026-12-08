export type ContentKind = "text" | "excel";

export type StageKind = "source" | "parser" | "transform" | "index" | "publisher";

export interface StageSpec {
  kind: StageKind;
  /** `name@version`，对应 registry 的键。 */
  plugin: string;
  config: unknown;
}

export interface ProcessingProfile {
  id: number;
  publicId: string;
  orgId: number;
  spaceId: number;
  name: string;
  version: number;
  contentKind: ContentKind;
  stages: StageSpec[];
  isDefault: boolean;
}

/**
 * 校验所需的最小插件目录视图；framework 的 `PluginRegistry` 结构兼容。
 * domain 不得依赖 framework，故在此声明 Port。
 */
export interface StageCatalog {
  get(nameAtVersion: string):
    | { readonly manifest: { readonly kind: StageKind; readonly supports: readonly ContentKind[] } }
    | undefined;
}

function invalid(reason: string): never {
  throw new Error(`profile_invalid: ${reason}`);
}

/**
 * 校验 profile 的步骤编排。规则集中在此，写入入口与编译计划共用。
 * 违规抛 `profile_invalid: <reason>`。
 */
export function validateProfileStages(
  stages: readonly StageSpec[],
  contentKind: ContentKind,
  registry: StageCatalog,
): void {
  const positions = (kind: StageKind) =>
    stages.flatMap((stage, index) => (stage.kind === kind ? [index] : []));

  const parserPositions = positions("parser");
  if (parserPositions.length !== 1) invalid("exactly one parser stage required");
  if (parserPositions[0] !== 0) invalid("parser must be the first stage");

  const publisherPositions = positions("publisher");
  if (publisherPositions.length !== 1) invalid("exactly one publisher stage required");
  if (publisherPositions[0] !== stages.length - 1) invalid("publisher must be the last stage");

  const indexCount = positions("index").length;
  if (indexCount > 1) invalid("at most one index stage allowed");
  if (indexCount > 0 && contentKind !== "text") {
    invalid(`index stage supports only text, not ${contentKind}`);
  }

  if (contentKind === "excel") {
    for (const stage of stages) {
      if (stage.kind !== "parser" && stage.kind !== "publisher") {
        invalid(`excel profile supports only parser and publisher, not ${stage.kind}`);
      }
    }
  }

  for (const stage of stages) {
    const entry = registry.get(stage.plugin);
    if (!entry) invalid(`unknown plugin ${stage.plugin}`);
    if (entry.manifest.kind !== stage.kind) {
      invalid(`plugin ${stage.plugin} is a ${entry.manifest.kind}, not ${stage.kind}`);
    }
    if (!entry.manifest.supports.includes(contentKind)) {
      invalid(
        `plugin ${stage.plugin} supports [${entry.manifest.supports.join(", ")}], not ${contentKind}`,
      );
    }
  }
}
