import { AppError } from "@corekg/framework";
import type { DocumentIr } from "@corekg/contracts";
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

export interface ChunkerStrategy {
  id: ChunkerVersionId;
  build(ir: DocumentIr): PassageDraft[];
}

/** Built-in deterministic chunkers; add a strategy here and to CHUNKER_VERSION_IDS. */
export const chunkerStrategies: readonly ChunkerStrategy[] = [
  { id: LEGACY_CHUNKER_VERSION, build: buildLegacyPassages },
  { id: V2_CHUNKER_VERSION, build: buildV2Passages },
  { id: CHUNKER_VERSION, build: buildPassages },
  { id: HEADING_CHUNKER_VERSION, build: buildHeadingPassages },
  { id: WINDOW_CHUNKER_VERSION, build: buildWindowPassages },
];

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
