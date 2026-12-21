import { describe, expect, it } from "vitest";
import { AGENT_STATUSES, agentCreateSchema, agentPatchSchema, agentResponseSchema } from "../src/index.js";

const agent = {
  id: "agt_01h8x9",
  name: "Support Bot",
  description: null,
  config: {},
  status: "active",
  created_at: "2026-12-20T00:00:00.000Z",
  updated_at: "2026-12-20T00:00:00.000Z",
};

describe("agents contracts", () => {
  it("mirrors the domain statuses", () => {
    expect(AGENT_STATUSES).toEqual(["active", "archived"]);
  });

  it("validates create payloads with name bounds and optional fields", () => {
    expect(agentCreateSchema.safeParse({ name: "Support Bot" }).success).toBe(true);
    expect(
      agentCreateSchema.safeParse({ name: "A", description: "d", config: { model: "x" } }).success,
    ).toBe(true);
    expect(agentCreateSchema.safeParse({}).success).toBe(false);
    expect(agentCreateSchema.safeParse({ name: "" }).success).toBe(false);
    expect(agentCreateSchema.safeParse({ name: "n".repeat(129) }).success).toBe(false);
    expect(agentCreateSchema.safeParse({ name: "ok", status: "active" }).success).toBe(false);
  });

  it("patch is partial, rejects empty payloads and unknown fields", () => {
    expect(agentPatchSchema.safeParse({}).success).toBe(false);
    expect(agentPatchSchema.safeParse({ description: "new" }).success).toBe(true);
    expect(agentPatchSchema.safeParse({ name: "n".repeat(129) }).success).toBe(false);
    expect(agentPatchSchema.safeParse({ status: "archived" }).success).toBe(false);
  });

  it("response rows are public ids only and strict against numeric internals", () => {
    expect("org_id" in agentResponseSchema.shape).toBe(false);
    expect(agentResponseSchema.safeParse(agent).success).toBe(true);
    expect(agentResponseSchema.safeParse({ ...agent, created_by: 7 }).success).toBe(false);
    expect(agentResponseSchema.safeParse({ ...agent, status: "deleted" }).success).toBe(false);
  });
});
