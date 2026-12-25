import type { DocumentIr } from "@corekg/contracts";
import { AppError, type PluginManifest } from "@corekg/framework";
import { z } from "zod";
import {
  CHUNKER_VERSION,
  HEADING_CHUNKER_VERSION,
  LEGACY_CHUNKER_VERSION,
  V2_CHUNKER_VERSION,
  WINDOW_CHUNKER_VERSION,
  type ChunkerVersionId,
  type PassageDraft,
} from "../domain/passage.js";
import {
  buildHeadingPassages,
  buildLegacyPassages,
  buildPassages,
  buildV2Passages,
  buildWindowPassages,
} from "./chunker.js";

export const CHUNKER_PLUGIN_VERSION = "1.0.0";

export const chunkerStrategyConfigSchema = z.strictObject({});

function manifestOf(id: ChunkerVersionId): PluginManifest {
  return {
    key: `chunker.${id}`,
    version: CHUNKER_PLUGIN_VERSION,
    kinds: ["transform"],
    configSchema: chunkerStrategyConfigSchema,
    inputs: ["ir"],
    outputs: ["passages"],
    supports: ["text"],
    defaultEnabled: true,
  };
}

export interface ChunkerStrategy {
  id: ChunkerVersionId;
  manifest: PluginManifest;
  build(ir: DocumentIr): PassageDraft[];
}

/** Built-in deterministic chunkers; add a strategy here and to CHUNKER_VERSION_IDS. */
export const chunkerStrategies: readonly ChunkerStrategy[] = [
  {
    id: LEGACY_CHUNKER_VERSION,
    manifest: manifestOf(LEGACY_CHUNKER_VERSION),
    build: buildLegacyPassages,
  },
  { id: V2_CHUNKER_VERSION, manifest: manifestOf(V2_CHUNKER_VERSION), build: buildV2Passages },
  { id: CHUNKER_VERSION, manifest: manifestOf(CHUNKER_VERSION), build: buildPassages },
  {
    id: HEADING_CHUNKER_VERSION,
    manifest: manifestOf(HEADING_CHUNKER_VERSION),
    build: buildHeadingPassages,
  },
  {
    id: WINDOW_CHUNKER_VERSION,
    manifest: manifestOf(WINDOW_CHUNKER_VERSION),
    build: buildWindowPassages,
  },
];

export const chunkerStrategyManifests: readonly PluginManifest[] = chunkerStrategies.map(
  (strategy) => strategy.manifest,
);

const BY_ID = new Map<string, ChunkerStrategy>(
  chunkerStrategies.map((strategy) => [strategy.id, strategy]),
);

export function resolveChunkerStrategy(version: string): ChunkerStrategy | undefined {
  return BY_ID.get(version);
}

export function chunkPassages(
  ir: DocumentIr,
  chunkerVersion: string = CHUNKER_VERSION,
): PassageDraft[] {
  const strategy = resolveChunkerStrategy(chunkerVersion);
  if (strategy === undefined) {
    throw new AppError("invalid_argument", 400, "chunker_version_invalid");
  }
  return strategy.build(ir);
}
