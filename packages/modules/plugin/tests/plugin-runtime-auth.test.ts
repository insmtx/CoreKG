import { describe, expect, it } from "vitest";
import type { FastifyRequest } from "fastify";
import { AppError, type NamespacePluginGate } from "@corekg/framework";
import { PluginRuntimeAuthenticatorService, type PluginRuntimeDeniedAudit } from "../src/application/plugin-runtime-auth.js";
import type { PluginTokenService } from "../src/application/plugin-token-service.js";
import type { PluginRuntimePrincipal } from "../src/domain/plugin-service.js";

const TOKEN = "ckp_" + "a".repeat(43);

const principal: PluginRuntimePrincipal = {
  tokenId: "tok_1",
  orgId: 7,
  namespaceId: 42,
  pluginKey: "acme.search",
  scopes: ["storage:read"],
  expiresAt: new Date("2027-01-01T00:00:00Z"),
};

const request = (headers: Record<string, unknown>, params?: Record<string, unknown>): FastifyRequest =>
  ({ headers, params }) as unknown as FastifyRequest;

const enabledGate: NamespacePluginGate = {
  isEnabled: async () => true,
  isAnyEnabled: async () => true,
  requireEnabled: async () => undefined,
};

const harness = (overrides?: {
  token?: PluginTokenService["authenticate"];
  gate?: NamespacePluginGate;
  resolve?: (orgId: number, publicIds: string[]) => Promise<number[]>;
}) => {
  const audits: PluginRuntimeDeniedAudit[] = [];
  const auth = new PluginRuntimeAuthenticatorService({
    tokenService: { authenticate: overrides?.token ?? (async (t) => (t === TOKEN ? principal : undefined)) },
    gate: overrides?.gate ?? enabledGate,
    spaces: { resolve: overrides?.resolve ?? (async (_org, ids) => (ids[0] === "space-a" ? [42] : [])) },
    auditDenied: async (entry) => {
      audits.push(entry);
    },
  });
  return { auth, audits };
};

describe("PluginRuntimeAuthenticatorService.authenticate", () => {
  it("401 unauthenticated on missing header, wrong scheme, empty token or array header", async () => {
    const { auth, audits } = harness();
    const cases = [
      {},
      { authorization: "Basic dXNlcjpwdw==" },
      { authorization: "Bearer" },
      { authorization: "Bearer " },
      { authorization: ["Bearer " + TOKEN, "Bearer x"] },
    ];
    for (const headers of cases) {
      await expect(auth.authenticate(request(headers))).rejects.toMatchObject({
        code: "unauthenticated",
        status: 401,
        message: "unauthenticated",
      });
    }
    expect(audits).toHaveLength(cases.length);
    for (const entry of audits) {
      expect(entry).toMatchObject({ orgId: 0, namespaceId: null, reason: "unauthenticated" });
      expect(entry.tokenId).toBeUndefined();
    }
    expect(JSON.stringify(audits)).not.toContain("ckp_");
  });

  it("401 invalid_plugin_token when the token service rejects, audit never leaks the token", async () => {
    const { auth, audits } = harness({ token: async () => undefined });
    await expect(auth.authenticate(request({ authorization: `Bearer ${TOKEN}` }))).rejects.toMatchObject({
      code: "invalid_plugin_token",
      status: 401,
      message: "invalid_plugin_token",
    });
    expect(audits).toEqual([{ orgId: 0, namespaceId: null, reason: "invalid_plugin_token" }]);
    const err = await auth.authenticate(request({ authorization: `Bearer ${TOKEN}` })).catch((e: unknown) => e);
    expect(JSON.stringify(err)).not.toContain(TOKEN);
  });

  it("carries namespacePublicId on pre-identity denials when the :ns param is present", async () => {
    const { auth, audits } = harness({ token: async () => undefined });
    await expect(
      auth.authenticate(request({ authorization: "Bearer nope" }, { ns: "space-a" })),
    ).rejects.toMatchObject({ code: "invalid_plugin_token" });
    await expect(auth.authenticate(request({}, { ns: "space-a" }))).rejects.toMatchObject({
      code: "unauthenticated",
    });
    expect(audits[0]).toMatchObject({ namespacePublicId: "space-a" });
    expect(audits[1]).toMatchObject({ namespacePublicId: "space-a" });

    const noNs = harness({ token: async () => undefined });
    await expect(noNs.auth.authenticate(request({ authorization: "Bearer nope" }))).rejects.toBeTruthy();
    expect(noNs.audits[0]).not.toHaveProperty("namespacePublicId");
  });

  it("returns the principal on success with no denied audit", async () => {
    const { auth, audits } = harness();
    await expect(
      auth.authenticate(request({ authorization: `Bearer ${TOKEN}` }, { ns: "space-a" })),
    ).resolves.toBe(principal);
    expect(audits).toEqual([]);
  });

  it("403 plugin_disabled when the gate disables the plugin, with full audit fields", async () => {
    const disabled: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async () => undefined,
    };
    const { auth, audits } = harness({ gate: disabled });
    await expect(
      auth.authenticate(request({ authorization: `Bearer ${TOKEN}` }, { ns: "space-a" })),
    ).rejects.toMatchObject({ code: "plugin_disabled", status: 403 });
    expect(audits).toEqual([
      {
        orgId: principal.orgId,
        namespaceId: principal.namespaceId,
        tokenId: principal.tokenId,
        pluginKey: principal.pluginKey,
        reason: "plugin_disabled",
      },
    ]);
  });

  it("403 namespace_mismatch when :ns resolves elsewhere or not at all, no existence leak", async () => {
    const { auth, audits } = harness({ resolve: async () => [99] });
    await expect(
      auth.authenticate(request({ authorization: `Bearer ${TOKEN}` }, { ns: "space-b" })),
    ).rejects.toMatchObject({ code: "namespace_mismatch", status: 403, message: "namespace_mismatch" });

    const empty = harness({ resolve: async () => [] });
    await expect(
      empty.auth.authenticate(request({ authorization: `Bearer ${TOKEN}` }, { ns: "ghost" })),
    ).rejects.toMatchObject({ code: "namespace_mismatch", status: 403 });

    expect(audits[0]).toMatchObject({
      orgId: principal.orgId,
      namespaceId: principal.namespaceId,
      tokenId: principal.tokenId,
      pluginKey: principal.pluginKey,
      reason: "namespace_mismatch",
    });
    expect(empty.audits[0]).toMatchObject({ reason: "namespace_mismatch" });
  });

  it("maps a not_found throw from spaces.resolve to the same 403 namespace_mismatch (real provider never returns [])", async () => {
    const { auth, audits } = harness({
      resolve: async () => {
        throw new AppError("not_found", 404, "namespace not found");
      },
    });
    await expect(
      auth.authenticate(request({ authorization: `Bearer ${TOKEN}` }, { ns: "ghost" })),
    ).rejects.toMatchObject({ code: "namespace_mismatch", status: 403, message: "namespace_mismatch" });
    expect(audits).toEqual([
      {
        orgId: principal.orgId,
        namespaceId: principal.namespaceId,
        tokenId: principal.tokenId,
        pluginKey: principal.pluginKey,
        reason: "namespace_mismatch",
      },
    ]);
  });

  it("propagates non-not_found resolve errors without a mismatch audit", async () => {
    const { auth, audits } = harness({
      resolve: async () => {
        throw new AppError("internal", 500, "db down");
      },
    });
    await expect(
      auth.authenticate(request({ authorization: `Bearer ${TOKEN}` }, { ns: "space-a" })),
    ).rejects.toMatchObject({ code: "internal", status: 500 });
    expect(audits).toEqual([]);
  });

  it("accepts case-insensitive Bearer and extra spacing", async () => {
    const { auth } = harness();
    for (const header of [`BEARER ${TOKEN}`, `Bearer  ${TOKEN}`]) {
      await expect(
        auth.authenticate(request({ authorization: header }, { ns: "space-a" })),
      ).resolves.toBe(principal);
    }
  });

  it("propagates auditDenied failures instead of masking auth errors", async () => {
    const auth = new PluginRuntimeAuthenticatorService({
      tokenService: { authenticate: async () => undefined },
      gate: enabledGate,
      spaces: { resolve: async () => [] },
      auditDenied: async () => {
        throw new Error("audit down");
      },
    });
    await expect(auth.authenticate(request({ authorization: `Bearer ${TOKEN}` }))).rejects.toThrow("audit down");
  });

  it("skips the namespace check when no :ns param is present", async () => {
    let resolved = 0;
    const { auth, audits } = harness({
      resolve: async (orgId, ids) => {
        resolved += 1;
        void orgId;
        void ids;
        return [];
      },
    });
    await expect(auth.authenticate(request({ authorization: `Bearer ${TOKEN}` }))).resolves.toBe(principal);
    await expect(
      auth.authenticate(request({ authorization: `Bearer ${TOKEN}` }, {})),
    ).resolves.toBe(principal);
    expect(resolved).toBe(0);
    expect(audits).toEqual([]);
  });
});

describe("PluginRuntimeAuthenticatorService.requireScope", () => {
  it("403 plugin_scope_denied with audit when the scope is missing", async () => {
    const { auth, audits } = harness();
    await expect(auth.requireScope(principal, "storage:write")).rejects.toMatchObject({
      code: "plugin_scope_denied",
      status: 403,
      message: "plugin_scope_denied",
    });
    expect(audits).toEqual([
      {
        orgId: principal.orgId,
        namespaceId: principal.namespaceId,
        tokenId: principal.tokenId,
        pluginKey: principal.pluginKey,
        reason: "plugin_scope_denied",
        scope: "storage:write",
      },
    ]);
  });

  it("resolves silently when the scope is granted", async () => {
    const { auth, audits } = harness();
    await expect(auth.requireScope(principal, "storage:read")).resolves.toBeUndefined();
    expect(audits).toEqual([]);
  });
});
