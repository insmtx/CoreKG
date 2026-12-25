import type { ArtifactContract, PluginCatalog, PluginKind } from "@corekg/framework";

export type { PluginKind };

export type ContentKind = "text" | "excel";

export type ProfilePurpose = "document_ingestion" | "document_parsing" | "custom";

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
  purpose: ProfilePurpose;
  contentKind: ContentKind;
  stages: StageSpec[];
  isDefault: boolean;
  corpusGovernance?: unknown;
  status?: "active" | "archived";
}

const STAGE_KINDS: readonly PluginKind[] = ["parser", "transform", "index", "publisher"];

// Mirrors the built-in artifact contracts in @corekg/contracts; module domain layers
// cannot import contracts. Exported for the drift test (tests/artifacts.test.ts).
export const DOCUMENT_VERSION: ArtifactContract = {
  key: "document_version",
  type: "corekg.document.version",
  schemaVersion: "1.0",
  required: true,
  cardinality: "one",
};
export const IR: ArtifactContract = {
  key: "ir",
  type: "corekg.document.ir",
  schemaVersion: "1.0",
  required: true,
  cardinality: "one",
};
export const PUBLISHED_VERSION: ArtifactContract = {
  key: "published_version",
  type: "corekg.document.publication",
  schemaVersion: "1.0",
  required: true,
  cardinality: "one",
};

function invalid(reason: string): Error {
  return new Error(`profile_invalid: ${reason}`);
}

function terminalArtifact(purpose: ProfilePurpose): ArtifactContract | undefined {
  if (purpose === "document_ingestion") {
    return PUBLISHED_VERSION;
  }
  if (purpose === "document_parsing") {
    return IR;
  }
  return undefined;
}

function assertArtifactMatches(
  expected: ArtifactContract,
  actual: ArtifactContract,
  label: string,
): void {
  if (expected.type !== actual.type) {
    throw invalid(`${label} type mismatch: expected ${expected.type}, got ${actual.type}`);
  }
  if (expected.schemaVersion !== actual.schemaVersion) {
    throw invalid(
      `${label} schemaVersion mismatch: expected ${expected.schemaVersion}, got ${actual.schemaVersion}`,
    );
  }
  if (expected.cardinality !== actual.cardinality) {
    throw invalid(
      `${label} cardinality mismatch: expected ${expected.cardinality}, got ${actual.cardinality}`,
    );
  }
}

export interface ValidateProfileInput {
  purpose: ProfilePurpose;
  contentKind: ContentKind;
  stages: StageSpec[];
}

/** Validates profile stages against plugin catalog manifests, artifact contracts and purpose. */
export function validateProfileStages(
  input: ValidateProfileInput,
  catalog: PluginCatalog,
): void {
  const { purpose, contentKind, stages } = input;
  if (stages.length === 0) {
    throw invalid("stages must not be empty");
  }

  const available = new Map<string, ArtifactContract>([
    [DOCUMENT_VERSION.key, DOCUMENT_VERSION],
  ]);

  for (const stage of stages) {
    if (!STAGE_KINDS.includes(stage.kind)) {
      throw invalid(`invalid stage kind ${stage.kind}`);
    }
    const at = stage.plugin.lastIndexOf("@");
    if (at <= 0 || at === stage.plugin.length - 1) {
      throw invalid(`plugin must be name@version: ${stage.plugin}`);
    }
    const manifest = catalog.get(stage.plugin);
    if (manifest === undefined) {
      throw invalid(`unknown plugin ${stage.plugin}`);
    }
    if (manifest.stage !== true) {
      throw invalid(`plugin ${stage.plugin} is not a pipeline stage`);
    }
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

    for (const contract of manifest.inputs) {
      const artifact = available.get(contract.key);
      if (artifact === undefined) {
        if (contract.required) {
          throw invalid(`missing required input ${contract.key} for ${stage.plugin}`);
        }
        continue;
      }
      assertArtifactMatches(contract, artifact, `input ${contract.key} for ${stage.plugin}`);
    }

    for (const contract of manifest.outputs) {
      if (available.has(contract.key)) {
        throw invalid(`duplicate output artifact ${contract.key} from ${stage.plugin}`);
      }
      available.set(contract.key, contract);
    }
  }

  const terminal = terminalArtifact(purpose);
  if (terminal !== undefined) {
    const artifact = available.get(terminal.key);
    if (artifact === undefined) {
      throw invalid(`purpose ${purpose} requires artifact ${terminal.key}`);
    }
    assertArtifactMatches(terminal, artifact, `purpose ${purpose} artifact ${terminal.key}`);
  }
}
