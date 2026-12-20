import { describe, expect, it } from "vitest";
import {
  CONFLICT_SIMILARITY_TRGM,
  CONFLICT_SIMILARITY_VECTOR,
  DEFAULT_CONFIDENCE,
  DEFAULT_IMPORTANCE,
  MEMORY_SCOPES,
  MEMORY_STATUSES,
  MEMORY_TYPES,
  MIN_AUTO_CONFIDENCE,
  retentionClassFor,
} from "../src/index.js";

describe("memory domain rules", () => {
  it("exposes the exact enums", () => {
    expect(MEMORY_SCOPES).toEqual(["user", "user_agent", "agent", "namespace"]);
    expect(MEMORY_TYPES).toEqual(["episodic", "semantic", "procedural", "summary"]);
    expect(MEMORY_STATUSES).toEqual(["active", "superseded", "archived", "forgotten"]);
  });

  it("maps namespace scope to shared memory retention for every type", () => {
    for (const memoryType of MEMORY_TYPES) {
      expect(retentionClassFor({ scopeType: "namespace", memoryType })).toBe("memory_shared");
    }
  });

  it("maps personal and agent scopes by memory type", () => {
    expect(retentionClassFor({ scopeType: "user", memoryType: "episodic" })).toBe("memory_episodic");
    expect(retentionClassFor({ scopeType: "user_agent", memoryType: "semantic" })).toBe("memory_semantic");
    expect(retentionClassFor({ scopeType: "agent", memoryType: "procedural" })).toBe("memory_procedural");
    expect(retentionClassFor({ scopeType: "user", memoryType: "summary" })).toBe("memory_summary");
  });

  it("pins the v1 conflict and extraction constants", () => {
    expect(CONFLICT_SIMILARITY_VECTOR).toBe(0.92);
    expect(CONFLICT_SIMILARITY_TRGM).toBe(0.75);
    expect(MIN_AUTO_CONFIDENCE).toBe(0.35);
    expect(DEFAULT_IMPORTANCE).toBe(0.5);
    expect(DEFAULT_CONFIDENCE).toBe(0.5);
  });
});
