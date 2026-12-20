export {
  CONFLICT_SIMILARITY_TRGM,
  CONFLICT_SIMILARITY_VECTOR,
  DEFAULT_CONFIDENCE,
  DEFAULT_IMPORTANCE,
  maxSensitivity,
  MEMORY_SCOPES,
  MEMORY_STATUSES,
  MEMORY_TYPES,
  MIN_AUTO_CONFIDENCE,
  resolveSensitivity,
  retentionClassFor,
  sensitivityFromProvenance,
  sensitivityRank,
} from "./domain/memory.js";
export type { MemoryItem, MemoryScopeType, MemoryStatus, MemoryType } from "./domain/memory.js";
export { MemoryWriteService } from "./application/memory-write-service.js";
export type { MemoryWriteServiceDeps } from "./application/memory-write-service.js";
export type {
  ConflictQuery,
  CorrectMemoryInput,
  CurrentMemoryPatch,
  Executor,
  ListMemoryInput,
  MemoryActor,
  MemoryConflictPort,
  MemoryNamespaceAccess,
  MemoryRepository,
  MemoryScopeIdentity,
  MemoryScopeRef,
  MemoryWriteResult,
  NewMemoryItem,
  NewMemoryVersion,
  RecallMemoryInput,
  Trx,
  WriteMemoryInput,
} from "./application/ports.js";
export { PostgresMemoryRepository } from "./infrastructure/postgres-memory.repository.js";
