import { describe, expect, it } from "vitest";
import { PLUGIN_RUNTIME_SCOPES as CONTRACT_SCOPES } from "@corekg/contracts";
import {
  PLUGIN_CAPABILITIES_DEFAULT,
  PLUGIN_QUERY_CAPABILITY_KEY,
  PLUGIN_RUNTIME_SCOPES,
  PLUGIN_TOKEN_DEFAULT_DAYS,
  PLUGIN_TOKEN_MAX_DAYS,
  type PluginServiceRecord,
  type PluginTokenRecord,
} from "../src/domain/plugin-service.js";

describe("plugin service domain", () => {
  it("keeps the scope list in sync with contracts", () => {
    expect(PLUGIN_RUNTIME_SCOPES).toEqual([
      "storage:read",
      "storage:write",
      "query:register",
      "query:execute",
    ]);
    expect(PLUGIN_RUNTIME_SCOPES).toEqual([...CONTRACT_SCOPES]);
  });

  it("pins token and capability constants", () => {
    expect(PLUGIN_TOKEN_DEFAULT_DAYS).toBe(90);
    expect(PLUGIN_TOKEN_MAX_DAYS).toBe(365);
    expect(PLUGIN_QUERY_CAPABILITY_KEY).toBe("query_source");
    expect(PLUGIN_CAPABILITIES_DEFAULT).toEqual({});
  });

  it("types service and token records with camelCase internal fields", () => {
    const service: PluginServiceRecord = {
      id: 1,
      publicId: "svc123",
      orgId: 2,
      namespaceId: 3,
      pluginKey: "acme.search",
      pluginVersion: "1.0.0",
      endpoint: "https://plugin.example.com/api",
      capabilities: { query_source: {} },
      status: "active",
      createdAt: new Date("2026-12-20T00:00:00.000Z"),
      updatedAt: new Date("2026-12-20T00:00:00.000Z"),
    };
    const token: PluginTokenRecord = {
      id: 4,
      publicId: "tok123",
      serviceId: service.id,
      orgId: service.orgId,
      namespaceId: service.namespaceId,
      pluginKey: service.pluginKey,
      tokenHash: "a".repeat(64),
      scopes: ["storage:read", "query:execute"],
      expiresAt: new Date("2027-03-20T00:00:00.000Z"),
      revokedAt: null,
      status: "active",
      createdAt: service.createdAt,
      updatedAt: service.updatedAt,
    };
    expect(service.status).toBe("active");
    expect(token.scopes).toHaveLength(2);
    expect(token.revokedAt).toBeNull();
  });
});
