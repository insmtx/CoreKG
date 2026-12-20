import type { DataClass } from "@corekg/catalog";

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
