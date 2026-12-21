import { SENSITIVITY_LEVELS, type SensitivityLevel } from "@corekg/permission";
import type { DataClass } from "@corekg/catalog";

export type { DataClass, SensitivityLevel };

export const MEMORY_SCOPES = ["user", "user_agent", "agent", "namespace"] as const;
export type MemoryScopeType = (typeof MEMORY_SCOPES)[number];

export const MEMORY_TYPES = ["episodic", "semantic", "procedural", "summary"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

export const MEMORY_STATUSES = ["active", "superseded", "archived", "forgotten"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export const CONFLICT_SIMILARITY_VECTOR = 0.92;
export const CONFLICT_SIMILARITY_TRGM = 0.75;
export const MIN_AUTO_CONFIDENCE = 0.35;
export const DEFAULT_IMPORTANCE = 0.5;
export const DEFAULT_CONFIDENCE = 0.5;

/** Retention class per design §6.3: namespace scope is shared memory, everything else follows the type. */
export function retentionClassFor(input: {
  scopeType: MemoryScopeType;
  memoryType: MemoryType;
}): DataClass {
  return input.scopeType === "namespace" ? "memory_shared" : `memory_${input.memoryType}`;
}

/** Design §10.2: the platform sensitivity ladder ordered low → high. */
export function sensitivityRank(level: SensitivityLevel): number {
  return SENSITIVITY_LEVELS.indexOf(level);
}

export function maxSensitivity(
  a: SensitivityLevel,
  b: SensitivityLevel,
): SensitivityLevel {
  return sensitivityRank(a) >= sensitivityRank(b) ? a : b;
}

function isSensitivityLevel(value: unknown): value is SensitivityLevel {
  return typeof value === "string" &&
    (SENSITIVITY_LEVELS as readonly string[]).includes(value);
}

/**
 * Highest sensitivity marker found in provenance (design §10.2: content inherits
 * its sources' maximum): `sensitivity`, `source_sensitivity`,
 * `sources[].sensitivity`, `source_sensitivities[]`. Unknown values are ignored.
 */
export function sensitivityFromProvenance(
  provenance: Record<string, unknown> | undefined,
): SensitivityLevel | null {
  if (provenance === undefined) return null;
  let best: SensitivityLevel | null = null;
  const bump = (value: unknown): void => {
    if (isSensitivityLevel(value) && (best === null || sensitivityRank(value) > sensitivityRank(best))) {
      best = value;
    }
  };
  bump(provenance["sensitivity"]);
  bump(provenance["source_sensitivity"]);
  const sources = provenance["sources"];
  if (Array.isArray(sources)) {
    for (const source of sources) {
      if (typeof source === "object" && source !== null) {
        bump((source as Record<string, unknown>)["sensitivity"]);
      }
    }
  }
  const list = provenance["source_sensitivities"];
  if (Array.isArray(list)) {
    for (const value of list) bump(value);
  }
  return best;
}

/** Effective stored sensitivity: input default `internal`, provenance can only raise it. */
export function resolveSensitivity(
  input: SensitivityLevel | undefined,
  provenance: Record<string, unknown> | undefined,
): SensitivityLevel {
  return maxSensitivity(input ?? "internal", sensitivityFromProvenance(provenance) ?? "public");
}

/** Authoritative current-view row (design §6.3 `memory_items`). */
export interface MemoryItem {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  scopeType: MemoryScopeType;
  subjectUserId: number | null;
  subjectAgentId: number | null;
  memoryType: MemoryType;
  content: string;
  contentHash: string;
  structured: Record<string, unknown>;
  importance: number;
  confidence: number;
  sensitivity: SensitivityLevel;
  provenance: Record<string, unknown>;
  currentVersionId: number | null;
  supersededById: number | null;
  validFrom: Date | null;
  validTo: Date | null;
  lastAccessedAt: Date | null;
  accessCount: number;
  expiresAt: Date | null;
  retentionClass: DataClass;
  status: MemoryStatus;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
}
