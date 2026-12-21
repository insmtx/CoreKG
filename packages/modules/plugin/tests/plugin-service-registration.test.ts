import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pluginTokenIssueResponseSchema } from "@corekg/contracts";
import {
  AppError,
  createDb,
  createPluginCatalog,
  createServer,
  destroyDb,
  runMigrations,
  type Db,
  type ModuleContext,
  type NamespacePluginGate,
} from "@corekg/framework";
import { z } from "zod";
import { createPluginModule, type PluginModuleServices } from "../src/module.js";
import type { PluginRuntimeStoragePort } from "../src/application/plugin-runtime-storage.js";
import { PluginServiceRegistry } from "../src/application/plugin-service-registry.js";
import { PluginTokenService } from "../src/application/plugin-token-service.js";
import { parseAllowedHosts } from "../src/domain/plugin-service.js";
import { PostgresPluginServiceRepository } from "../src/infrastructure/postgres-plugin-service.repository.js";
import { PostgresPluginTokenRepository } from "../src/infrastructure/postgres-plugin-token.repository.js";
import { registerPluginServiceRoutes } from "../src/interfaces/plugin-service.routes.js";

const DAY = 86_400_000;
const hash = (value: string): string => createHash("sha256").update(value).digest("hex");
const gateState = { enabled: true };

const gate: NamespacePluginGate = {
  isEnabled: async () => gateState.enabled,
  isAnyEnabled: async () => gateState.enabled,
  requireEnabled: async (_namespaceId, pluginKey) => {
    if (!gateState.enabled) {
      throw new AppError("plugin_disabled", 409, `plugin_disabled:${pluginKey}`);
    }
  },
};

describe("parseAllowedHosts", () => {
  it("splits, trims, lowercases and drops empty entries", () => {
    expect(parseAllowedHosts(" Internal.Plugin.Test ,, 127.0.0.1 ")).toEqual([
      "internal.plugin.test",
      "127.0.0.1",
    ]);
    expect(parseAllowedHosts("")).toEqual([]);
    expect(parseAllowedHosts(",,")).toEqual([]);
  });
});

describe("PluginServiceRegistry gate", () => {
  it("returns 409 plugin_disabled when the gate only reports isEnabled false", async () => {
    const registry = new PluginServiceRegistry({
      db: {} as Db,
      repository: {
        list: async () => [],
        findActive: async () => undefined,
        findAny: async () => undefined,
        lockActive: async () => undefined,
        updateCapabilities: async () => {
          throw new Error("unreachable");
        },
        upsertActive: async () => {
          throw new Error("unreachable");
        },
      },
      // A gate whose requireEnabled is a no-op must still be denied.
      gate: { isEnabled: async () => false, isAnyEnabled: async () => false, requireEnabled: async () => undefined },
      allowedHosts: [],
    });
    await expect(
      registry.register({
        orgId: 1,
        namespaceId: 2,
        pluginKey: "acme.search",
        actorId: 3,
        endpoint: "https://plugin.example.com/v1",
        pluginVersion: "1.0.0",
      }),
    ).rejects.toMatchObject({ code: "plugin_disabled", status: 409 });
  });
});

const url = process.env.TEST_DATABASE_URL;
const schema = `plugin_reg_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("plugin service registration and tokens", () => {
  let db: Db;
  let orgId = 0;
  let ns1 = 0;
  let ns2 = 0;
  let registry: PluginServiceRegistry;
  let tokenService: PluginTokenService;
  let app: ReturnType<typeof createServer>;
  const access = { deny: false };
  const namespaces = new Map<string, number>();

  const servicePath = (ns: string, key: string): string =>
    `/v3/namespaces/${ns}/plugins/${key}/service`;
  const tokensPath = (ns: string, key: string): string =>
    `/v3/namespaces/${ns}/plugins/${key}/tokens`;
  const auth = { authorization: "Bearer tok" };

  const registerViaRoute = (
    method: "POST" | "PUT",
    ns: string,
    key: string,
    body: unknown,
    headers: Record<string, string> = auth,
  ) => app.inject({ method, url: servicePath(ns, key), headers, payload: body as object });

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const rows = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'One'), (${pid()}, ${orgId}, 'Two') returning id, public_id
    `.execute(db);
    ns1 = Number(rows.rows[0]!.id);
    ns2 = Number(rows.rows[1]!.id);
    namespaces.set("sp1", ns1);
    namespaces.set("sp2", ns2);

    const serviceRepository = new PostgresPluginServiceRepository(db);
    const tokenRepository = new PostgresPluginTokenRepository(db);
    registry = new PluginServiceRegistry({
      db,
      repository: serviceRepository,
      gate,
      allowedHosts: parseAllowedHosts("internal.plugin.test,127.0.0.1"),
    });
    tokenService = new PluginTokenService({
      db,
      services: serviceRepository,
      tokens: tokenRepository,
    });

    app = createServer({
      service: "plugin-service-registration-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerPluginServiceRoutes(app, {
      registry,
      tokenService,
      gate,
      authenticator: {
        authenticate: async (request) => {
          if (request.headers.authorization !== "Bearer tok") {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: () => ({ kind: "user", userId: 7, orgId }),
      },
      spaces: {
        resolve: async (_orgId, publicIds) =>
          publicIds.map((id) => namespaces.get(id)).filter((id) => id !== undefined),
      },
      authorizer: {
        require: async () => {
          if (access.deny) {
            throw new AppError("forbidden", 403, "forbidden");
          }
        },
      },
    });
  });

  afterAll(async () => {
    if (app !== undefined) {
      await app.close();
    }
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("runs migration v3.4_0003 and creates the plugin storage tables", async () => {
    const tables = await sql<{ table_name: string }>`
      select table_name from information_schema.tables
      where table_schema = current_schema() and table_name like 'plugin_%'
    `.execute(db);
    expect(tables.rows.map((row) => row.table_name).sort()).toEqual([
      "plugin_collections",
      "plugin_records",
      "plugin_service_tokens",
      "plugin_services",
      "plugin_storage_quotas",
    ]);
  });

  it("denies registration and issuance while the plugin is not enabled", async () => {
    gateState.enabled = false;
    try {
      const disabled = await registerViaRoute("POST", "sp1", "gate.off", {
        endpoint: "https://plugin.example.com/v1",
        plugin_version: "1.0.0",
      });
      expect(disabled.statusCode).toBe(409);
      expect(disabled.json().code).toContain("plugin_disabled");

      const denied = await app.inject({
        method: "POST",
        url: tokensPath("sp1", "gate.off"),
        headers: auth,
        payload: { scopes: ["storage:read"] },
      });
      expect(denied.statusCode).toBe(409);
      expect(denied.json().code).toContain("plugin_disabled");
    } finally {
      gateState.enabled = true;
    }
  });

  it("rejects unsafe endpoints and accepts allowlisted private and public ones", async () => {
    const base = {
      orgId,
      namespaceId: ns1,
      pluginKey: "endpoint.check",
      actorId: 7,
      pluginVersion: "1.0.0",
    };
    const rejected = [
      "ftp://plugin.example.com/v1",
      "not a url",
      "",
      "https://user:pass@plugin.example.com/v1",
      "http://metadata.google.internal/computeMetadata/v1",
      "http://metadata/latest",
      "http://[fd00:ec2::254]/latest",
      "http://10.0.0.8:8080/search",
      "http://localhost:9200/search",
    ];
    for (const endpoint of rejected) {
      await expect(registry.register({ ...base, endpoint })).rejects.toMatchObject({
        code: "invalid_argument",
        status: 400,
        message: "invalid_url",
      });
    }

    const allowed = await registry.register({ ...base, endpoint: " http://127.0.0.1:9100/search " });
    expect(allowed.endpoint).toBe("http://127.0.0.1:9100/search");
    const publicOne = await registry.register({
      ...base,
      pluginKey: "endpoint.public",
      endpoint: "https://plugin.example.com/v1",
    });
    expect(publicOne.pluginKey).toBe("endpoint.public");
  });

  it("registers, lists and updates a service keeping its public id and capabilities", async () => {
    const capabilities = { query_source: {}, custom: "value" };
    const first = await registry.register({
      orgId,
      namespaceId: ns1,
      pluginKey: "acme.search",
      actorId: 7,
      endpoint: "https://search.example.com/v1",
      pluginVersion: "1.0.0",
      capabilities,
    });
    expect(first.publicId).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(first.status).toBe("active");

    const listed = await registry.list(orgId, ns1);
    expect(listed.map((row) => row.pluginKey)).toContain("acme.search");
    expect(listed.map((row) => row.pluginKey)).toEqual([...listed.map((r) => r.pluginKey)].sort());
    expect(await registry.list(orgId, ns2)).toEqual([]);
    expect((await registry.getActive(orgId, ns1, "acme.search"))?.publicId).toBe(first.publicId);
    expect(await registry.getActive(orgId, ns1, "missing.key")).toBeUndefined();

    const updated = await registry.register({
      orgId,
      namespaceId: ns1,
      pluginKey: "acme.search",
      actorId: 7,
      endpoint: "https://search.example.com/v2",
      pluginVersion: "2.0.0",
    });
    expect(updated.publicId).toBe(first.publicId);
    expect(updated.id).toBe(first.id);
    expect(updated.endpoint).toBe("https://search.example.com/v2");
    expect(updated.pluginVersion).toBe("2.0.0");
    expect(updated.capabilities).toEqual(capabilities);

    const replaced = await registry.register({
      orgId,
      namespaceId: ns1,
      pluginKey: "acme.search",
      actorId: 7,
      endpoint: "https://search.example.com/v2",
      pluginVersion: "2.0.1",
      capabilities: { other: 1 },
    });
    expect(replaced.capabilities).toEqual({ other: 1 });
  });

  it("validates capabilities and query_source declarations", async () => {
    const base = {
      orgId,
      namespaceId: ns1,
      pluginKey: "capability.check",
      actorId: 7,
      endpoint: "https://cap.example.com/v1",
      pluginVersion: "1.0.0",
    };
    await expect(
      registry.register({ ...base, capabilities: "nope" as unknown as Record<string, unknown> }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    await expect(
      registry.register({
        ...base,
        capabilities: { query_source: { foo: { name: "bar", input_schema: {} } } },
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400, message: "invalid_capabilities" });
    await expect(
      registry.register({ ...base, capabilities: { query_source: { foo: { name: "foo" } } } }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    await expect(
      registry.register({ ...base, capabilities: { query_source: [] } }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });

    const stored = await registry.register({
      ...base,
      capabilities: {
        query_source: {
          articles: { name: "articles", input_schema: { q: { type: "string" } }, limits: { max_rows: 10 } },
        },
      },
    });
    expect(stored.capabilities).toEqual({
      query_source: {
        articles: { name: "articles", input_schema: { q: { type: "string" } }, limits: { max_rows: 10 } },
      },
    });
  });

  it("issues tokens with bounded lifetimes and stores only the hash", async () => {
    await registry.register({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.issue",
      actorId: 7,
      endpoint: "https://token.example.com/v1",
      pluginVersion: "1.0.0",
    });

    const issued = await tokenService.issue({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.issue",
      actorId: 7,
      scopes: ["storage:read", "query:execute"],
    });
    expect(issued.token).toMatch(/^ckp_[A-Za-z0-9_-]{43}$/);
    expect(issued.tokenId).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(Math.abs(issued.expiresAt.getTime() - Date.now() - 90 * DAY)).toBeLessThan(10 * DAY);
    expect(issued.scopes).toEqual(["storage:read", "query:execute"]);

    const row = await sql<{ token_hash: string; status: string; service_id: string }>`
      select token_hash, status, service_id from plugin_service_tokens where public_id = ${issued.tokenId}
    `.execute(db);
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0]!.token_hash).toBe(hash(issued.token));
    expect(row.rows[0]!.token_hash).not.toBe(issued.token);
    expect(row.rows[0]!.status).toBe("active");

    const max = await tokenService.issue({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.issue",
      actorId: 7,
      scopes: ["storage:read"],
      expiresInDays: 365,
    });
    expect(Math.abs(max.expiresAt.getTime() - Date.now() - 365 * DAY)).toBeLessThan(10 * DAY);

    for (const expiresInDays of [366, 0, -1, 1.5]) {
      await expect(
        tokenService.issue({
          orgId,
          namespaceId: ns1,
          pluginKey: "token.issue",
          actorId: 7,
          scopes: ["storage:read"],
          expiresInDays,
        }),
      ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    }
    for (const scopes of [[], ["bogus:scope"], ["storage:read", "storage:read"]]) {
      await expect(
        tokenService.issue({
          orgId,
          namespaceId: ns1,
          pluginKey: "token.issue",
          actorId: 7,
          scopes: scopes as never,
        }),
      ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    }
    await expect(
      tokenService.issue({
        orgId,
        namespaceId: ns1,
        pluginKey: "never.registered",
        actorId: 7,
        scopes: ["storage:read"],
      }),
    ).rejects.toMatchObject({ code: "not_found", status: 404, message: "plugin_service_not_found" });
  });

  it("authenticates active tokens and rejects revoked, expired or disabled ones", async () => {
    await registry.register({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.auth",
      actorId: 7,
      endpoint: "https://auth.example.com/v1",
      pluginVersion: "1.0.0",
    });
    const issued = await tokenService.issue({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.auth",
      actorId: 7,
      scopes: ["storage:write"],
    });

    const principal = await tokenService.authenticate(issued.token);
    expect(principal).toMatchObject({
      tokenId: issued.tokenId,
      orgId,
      namespaceId: ns1,
      pluginKey: "token.auth",
      scopes: ["storage:write"],
    });
    expect(principal?.expiresAt.getTime()).toBe(issued.expiresAt.getTime());

    expect(await tokenService.authenticate("")).toBeUndefined();
    expect(await tokenService.authenticate("not-a-token")).toBeUndefined();
    expect(await tokenService.authenticate(`ckp_${"x".repeat(43)}`)).toBeUndefined();

    await tokenService.revoke({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.auth",
      tokenId: issued.tokenId,
      actorId: 7,
    });
    expect(await tokenService.authenticate(issued.token)).toBeUndefined();
    // Revoking again is idempotent.
    await tokenService.revoke({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.auth",
      tokenId: issued.tokenId,
      actorId: 7,
    });
    await expect(
      tokenService.revoke({
        orgId,
        namespaceId: ns1,
        pluginKey: "token.auth",
        tokenId: "missing-token",
        actorId: 7,
      }),
    ).rejects.toMatchObject({ code: "not_found", status: 404, message: "plugin_token_not_found" });

    const expired = `ckp_${randomBytes(32).toString("base64url")}`;
    const service = await registry.getActive(orgId, ns1, "token.auth");
    await sql`
      insert into plugin_service_tokens (
        public_id, org_id, namespace_id, service_id, plugin_key, token_hash,
        scopes, expires_at, status, created_by
      ) values (
        ${pid()}, ${orgId}, ${ns1}, ${String(service!.id)}, 'token.auth', ${hash(expired)},
        '["storage:read"]'::jsonb, now() - interval '1 day', 'active', 7
      )
    `.execute(db);
    expect(await tokenService.authenticate(expired)).toBeUndefined();

    const live = await tokenService.issue({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.auth",
      actorId: 7,
      scopes: ["storage:read"],
    });
    await sql`update plugin_services set status = 'disabled' where id = ${String(service!.id)}`.execute(db);
    try {
      expect(await tokenService.authenticate(live.token)).toBeUndefined();
    } finally {
      await sql`update plugin_services set status = 'active' where id = ${String(service!.id)}`.execute(db);
    }
    expect(await tokenService.authenticate(live.token)).toBeDefined();

    // A token is scoped to its plugin key: revoking under another key does not find it.
    await expect(
      tokenService.revoke({
        orgId,
        namespaceId: ns1,
        pluginKey: "other.plugin",
        tokenId: live.tokenId,
        actorId: 7,
      }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("rotates tokens, revoking the service's previous active tokens", async () => {
    await registry.register({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.rotate",
      actorId: 7,
      endpoint: "https://rotate.example.com/v1",
      pluginVersion: "1.0.0",
    });
    const first = await tokenService.issue({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.rotate",
      actorId: 7,
      scopes: ["storage:read"],
    });
    const second = await tokenService.issue({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.rotate",
      actorId: 7,
      scopes: ["storage:read"],
    });
    expect(await tokenService.authenticate(first.token)).toBeDefined();
    expect(await tokenService.authenticate(second.token)).toBeDefined();

    const rotated = await tokenService.issue({
      orgId,
      namespaceId: ns1,
      pluginKey: "token.rotate",
      actorId: 7,
      scopes: ["storage:write"],
      rotate: true,
    });
    expect(await tokenService.authenticate(first.token)).toBeUndefined();
    expect(await tokenService.authenticate(second.token)).toBeUndefined();
    expect(await tokenService.authenticate(rotated.token)).toBeDefined();

    const counts = await sql<{ revoked: string }>`
      select count(*)::text as revoked from plugin_service_tokens
      where plugin_key = 'token.rotate' and status = 'revoked'
    `.execute(db);
    expect(counts.rows[0]!.revoked).toBe("2");
  });

  it("serves the management routes with snake_case DTOs and one plaintext token", async () => {
    const created = await registerViaRoute("POST", "sp1", "route.service", {
      endpoint: "https://route.example.com/v1",
      plugin_version: "1.0.0",
      capabilities: { query_source: {} },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({
      id: expect.any(String),
      plugin_key: "route.service",
      plugin_version: "1.0.0",
      endpoint: "https://route.example.com/v1",
      capabilities: { query_source: {} },
      status: "active",
      created_at: expect.any(String),
      updated_at: expect.any(String),
    });
    expect(created.json()).not.toHaveProperty("token_hash");
    expect(created.json().id).toMatch(/^[0-9A-Za-z]{12}$/);

    const replaced = await registerViaRoute("PUT", "sp1", "route.service", {
      endpoint: "https://route.example.com/v2",
      plugin_version: "2.0.0",
    });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json().id).toBe(created.json().id);

    const badBody = await registerViaRoute("POST", "sp1", "route.service", {
      endpoint: "https://route.example.com/v1",
      plugin_version: "1.0.0",
      extra: true,
    });
    expect(badBody.statusCode).toBe(400);
    const badEndpoint = await registerViaRoute("POST", "sp1", "route.service", {
      endpoint: "ftp://route.example.com",
      plugin_version: "1.0.0",
    });
    expect(badEndpoint.statusCode).toBe(400);

    const issued = await app.inject({
      method: "POST",
      url: tokensPath("sp1", "route.service"),
      headers: auth,
      payload: { scopes: ["storage:read", "storage:write"], expires_in_days: 30 },
    });
    expect(issued.statusCode).toBe(200);
    const body = issued.json();
    expect(pluginTokenIssueResponseSchema.safeParse(body).success).toBe(true);
    expect(body.token).toMatch(/^ckp_/);
    expect(JSON.stringify(body).split(body.token).length - 1).toBe(1);
    expect(replaced.payload).not.toContain(body.token);

    const revoked = await app.inject({
      method: "DELETE",
      url: `${tokensPath("sp1", "route.service")}/${body.token_id}`,
      headers: auth,
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toEqual({ token_id: body.token_id, revoked: true });
    expect(revoked.payload).not.toContain(body.token);

    const badScopes = await app.inject({
      method: "POST",
      url: tokensPath("sp1", "route.service"),
      headers: auth,
      payload: { scopes: [] },
    });
    expect(badScopes.statusCode).toBe(400);

    const missingNamespace = await registerViaRoute("POST", "nope", "route.service", {
      endpoint: "https://route.example.com/v1",
      plugin_version: "1.0.0",
    });
    expect(missingNamespace.statusCode).toBe(404);
  });

  it("requires authentication and namespace write on every management route", async () => {
    const anonymous = await registerViaRoute(
      "POST",
      "sp1",
      "route.acl",
      { endpoint: "https://route.example.com/v1", plugin_version: "1.0.0" },
      {},
    );
    expect(anonymous.statusCode).toBe(401);

    access.deny = true;
    try {
      const denied = await registerViaRoute("POST", "sp1", "route.acl", {
        endpoint: "https://route.example.com/v1",
        plugin_version: "1.0.0",
      });
      expect(denied.statusCode).toBe(403);
      const deniedIssue = await app.inject({
        method: "POST",
        url: tokensPath("sp1", "route.acl"),
        headers: auth,
        payload: { scopes: ["storage:read"] },
      });
      expect(deniedIssue.statusCode).toBe(403);
      const deniedRevoke = await app.inject({
        method: "DELETE",
        url: `${tokensPath("sp1", "route.acl")}/whatever`,
        headers: auth,
      });
      expect(deniedRevoke.statusCode).toBe(403);
    } finally {
      access.deny = false;
    }

    const ok = await registerViaRoute("POST", "sp1", "route.acl", {
      endpoint: "https://route.example.com/v1",
      plugin_version: "1.0.0",
    });
    expect(ok.statusCode).toBe(200);
  });

  it("audits registration, issuance and revocation without token material", async () => {
    const key = "audit.check";
    await registry.register({
      orgId,
      namespaceId: ns1,
      pluginKey: key,
      actorId: 7,
      endpoint: "https://audit.example.com/v1",
      pluginVersion: "1.0.0",
      capabilities: { query_source: {} },
    });
    const issued = await tokenService.issue({
      orgId,
      namespaceId: ns1,
      pluginKey: key,
      actorId: 7,
      scopes: ["storage:read", "storage:write"],
      rotate: true,
    });
    await tokenService.revoke({
      orgId,
      namespaceId: ns1,
      pluginKey: key,
      tokenId: issued.tokenId,
      actorId: 7,
    });

    const audits = await sql<{ action: string; before: unknown; after: unknown }>`
      select action, "before", "after" from audit_logs
      where action in ('plugin.service.registered', 'plugin.token.issued', 'plugin.token.revoked')
        and coalesce("after" ->> 'plugin_key', "before" ->> 'plugin_key') = ${key}
      order by id desc
    `.execute(db);
    const actions = audits.rows.map((row) => row.action);
    expect(actions).toContain("plugin.service.registered");
    expect(actions).toContain("plugin.token.issued");
    expect(actions).toContain("plugin.token.revoked");

    const serialized = JSON.stringify(audits.rows);
    expect(serialized).not.toContain(issued.token);
    expect(serialized).not.toContain(hash(issued.token));
    expect(serialized).not.toContain("token_hash");

    const register = audits.rows.find((row) => row.action === "plugin.service.registered");
    expect(register?.after).toMatchObject({ plugin_key: key, endpoint: "https://audit.example.com/v1" });
    expect(register?.after).toMatchObject({ capability_keys: ["query_source"] });

    const issue = audits.rows.find((row) => row.action === "plugin.token.issued");
    expect(issue?.after).toMatchObject({ scopes: ["storage:read", "storage:write"], rotated: true, revoked: 0 });
    expect(issue?.after).toHaveProperty("expires_at");
  });
});

describe("createPluginModule service wiring", () => {
  it("mounts the service routes and hands the services to the host", async () => {
    const catalog = createPluginCatalog([
      {
        key: "document.tags",
        version: "1.0.0",
        kinds: ["capability"],
        configSchema: z.strictObject({}),
        inputs: [],
        outputs: [],
        resourceTypes: ["tag"],
      },
    ]);
    const fakeTrx = {
      getExecutor() {
        return this;
      },
      withPlugins() {
        return this;
      },
      transformQuery(node: unknown) {
        return node;
      },
      executeQuery: async () => ({ rows: [], numAffectedRows: 0n }),
    };
    const db = {
      transaction: () => ({ execute: async (fn: (trx: unknown) => unknown) => fn(fakeTrx) }),
    } as unknown as Db;
    const app = createServer({
      service: "plugin-module-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    const holder: { services?: PluginModuleServices } = {};
    createPluginModule({
      catalog,
      authenticator: {
        authenticate: async () => {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        },
        principalOf: () => ({ kind: "user", userId: 1, orgId: 1 }),
      },
      spaces: { resolve: async () => [1] },
      authorizer: { require: async () => undefined },
      // The service routes under test never reach the runtime storage port.
      storagePlugin: {} as PluginRuntimeStoragePort,
      onServices: (services) => {
        holder.services = services;
      },
    }).register?.(app, {
      config: { service: "plugin-module-test" },
      logger: app.log,
      db,
    } as unknown as ModuleContext);
    await app.ready();

    expect(holder.services?.registry).toBeInstanceOf(PluginServiceRegistry);
    expect(holder.services?.tokenService).toBeInstanceOf(PluginTokenService);
    // Both route families are live on the same app (`:id` and `:ns` do not collide).
    expect((await app.inject({ method: "GET", url: "/v3/namespaces/sp1/plugins" })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v3/namespaces/sp1/plugins/document.tags/service",
          payload: {},
        })
      ).statusCode,
    ).toBe(401);
    await app.close();
  });
});
