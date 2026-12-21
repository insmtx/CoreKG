import { createHmac, randomBytes } from "node:crypto";
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { sql } from "kysely";
import multipart from "@fastify/multipart";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pluginQuerySourceListResponseSchema } from "@corekg/contracts";
import {
  AppError,
  createDb,
  createServer,
  destroyDb,
  runMigrations,
  type AppServer,
  type Db,
  type NamespacePluginGate,
} from "@corekg/framework";
import {
  PluginServiceDirectory,
  PluginServiceInvoker,
  PluginServiceRegistry,
  createPluginServiceDirectory,
  createPluginServiceInvoker,
  registerPluginRuntimeRoutes,
  type PluginRuntimeAuthenticator,
} from "../src/index.js";
import type { PluginRuntimePrincipal } from "../src/domain/plugin-service.js";
import type { PluginRuntimeStoragePort } from "../src/application/plugin-runtime-storage.js";
import { PostgresPluginServiceRepository } from "../src/infrastructure/postgres-plugin-service.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `plugin_inv_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");
const cap = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  name,
  input_schema: { type: "object" },
  ...extra,
});
const base = (ns: string): string => `/v3/plugin-runtime/v1/namespaces/${ns}`;
const SECRET = "callback-secret-xyz";

const openGate: NamespacePluginGate = {
  isEnabled: async () => true,
  isAnyEnabled: async () => true,
  requireEnabled: async () => undefined,
};

/** Never reached: the query-source routes only touch `querySources`. */
const unusedStorage = {} as unknown as PluginRuntimeStoragePort;
const stubDb = {} as unknown as Db;

describe("PluginServiceInvoker validation (no db, no network)", () => {
  const repository = {
    findActive: async () => undefined,
    findAny: async () => undefined,
  };
  const invoker = new PluginServiceInvoker({ db: stubDb, repository, callbackSecret: SECRET });
  const okInput = {
    orgId: 1,
    namespaceId: 1,
    pluginKey: "p",
    path: "/x",
    body: {},
  };

  it.each([
    [{ ...okInput, path: "x" }, "invalid_path"],
    [{ ...okInput, path: "//evil/x" }, "invalid_path"],
    [{ ...okInput, path: "/a\\b" }, "invalid_path"],
    [{ ...okInput, path: "/a\u0000b" }, "invalid_path"],
    [{ ...okInput, body: undefined }, "invalid_body"],
    [{ ...okInput, timeoutMs: 0 }, "invalid_timeout"],
    [{ ...okInput, timeoutMs: 120_001 }, "invalid_timeout"],
    [{ ...okInput, maxBytes: 0 }, "invalid_max_bytes"],
    [{ ...okInput, maxBytes: 10 * 1024 * 1024 + 1 }, "invalid_max_bytes"],
    [{ ...okInput, orgId: 0 }, "invalid_namespace"],
    [{ ...okInput, pluginKey: " " }, "invalid_plugin_key"],
    [{ ...okInput, pluginKey: "a".repeat(129) }, "invalid_plugin_key"],
  ])("rejects %# before any lookup", async (input, reason) => {
    await expect(invoker.invoke(input)).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
      message: reason,
    });
  });
});

describe.skipIf(!url)("plugin query sources (PG)", () => {
  let db: Db;
  let orgId = 0;
  let nsRoutes = 0;
  let nsReg = 0;
  let nsDir = 0;
  let nsInv = 0;
  let serviceRepository: PostgresPluginServiceRepository;
  let registry: PluginServiceRegistry;
  let app: ReturnType<typeof createServer>;
  let server: Server;
  let endpoint = "";
  let hits = 0;
  let qsServiceId = 0;
  const captures: Array<{ headers: IncomingHttpHeaders; body: string; path: string }> = [];
  const principals: Record<string, PluginRuntimePrincipal> = {};

  const insertService = async (input: {
    namespaceId: number;
    pluginKey: string;
    status: "active" | "disabled";
    capabilities?: Record<string, unknown>;
    endpointUrl?: string;
  }): Promise<number> => {
    const rows = await sql<{ id: string }>`
      insert into plugin_services (
        public_id, org_id, namespace_id, plugin_key, plugin_version, endpoint, capabilities, status
      ) values (
        ${pid()}, ${orgId}, ${input.namespaceId}, ${input.pluginKey}, '1.0.0',
        ${input.endpointUrl ?? "http://plugin.invalid"},
        ${JSON.stringify(input.capabilities ?? {})}::jsonb, ${input.status}
      ) returning id
    `.execute(db);
    const id = Number(rows.rows[0]!.id);
    return id;
  };

  const auditsFor = async (action: string): Promise<Array<{ resource_id: string | null; after: Record<string, unknown> }>> => {
    const rows = await sql<{ resource_id: string | null; after: Record<string, unknown> }>`
      select resource_id, "after" from audit_logs
      where org_id = ${orgId} and action = ${action} order by id
    `.execute(db);
    return rows.rows;
  };

  const outboxFor = async (aggregateId: number): Promise<Array<{ event_type: string; payload: Record<string, unknown> }>> => {
    const rows = await sql<{ event_type: string; payload: Record<string, unknown> }>`
      select event_type, payload from outbox_events
      where aggregate_type = 'plugin_service' and aggregate_id = ${String(aggregateId)} order by id
    `.execute(db);
    return rows.rows;
  };

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Invoker Org') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const rows = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'routes'), (${pid()}, ${orgId}, 'reg'),
             (${pid()}, ${orgId}, 'dir'), (${pid()}, ${orgId}, 'inv') returning id
    `.execute(db);
    nsRoutes = Number(rows.rows[0]!.id);
    nsReg = Number(rows.rows[1]!.id);
    nsDir = Number(rows.rows[2]!.id);
    nsInv = Number(rows.rows[3]!.id);

    server = createHttpServer((request, response) => {
      hits += 1;
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const path = request.url ?? "";
        captures.push({ headers: request.headers, body: Buffer.concat(chunks).toString("utf8"), path });
        if (path === "/ok") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ echo: captures[captures.length - 1]!.body }));
        } else if (path === "/text") {
          response.writeHead(200, { "content-type": "text/plain" });
          response.end("plain-hi");
        } else if (path === "/empty") {
          response.writeHead(200);
          response.end();
        } else if (path === "/gone") {
          response.writeHead(404, { "content-type": "application/json" });
          response.end(JSON.stringify({ code: "gone" }));
        } else if (path === "/redir") {
          response.writeHead(302, { location: "/ok" });
          response.end();
        } else if (path === "/big") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ blob: "x".repeat(8192) }));
        } else if (path === "/slow") {
          setTimeout(() => {
            response.writeHead(200);
            response.end("{}");
          }, 400);
        } else {
          response.writeHead(500);
          response.end();
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    serviceRepository = new PostgresPluginServiceRepository(db);
    registry = new PluginServiceRegistry({
      db,
      repository: serviceRepository,
      gate: openGate,
      allowedHosts: [],
    });

    const principal = (tokenId: string, scopes: PluginRuntimePrincipal["scopes"], pluginKey = "qs.plugin"): PluginRuntimePrincipal => ({
      tokenId,
      orgId,
      namespaceId: nsRoutes,
      pluginKey,
      scopes,
      expiresAt: new Date(Date.now() + 60_000),
    });
    principals["tok-qs"] = principal("tok-qs", ["query:register", "storage:read"]);
    principals["tok-ro"] = principal("tok-ro", ["storage:read"]);
    principals["tok-none"] = principal("tok-none", ["storage:write"]);
    principals["tok-ghost"] = principal("tok-ghost", ["query:register", "storage:read"], "ghost.plugin");

    const runtimeAuth: PluginRuntimeAuthenticator = {
      authenticate: async (request) => {
        const match = /^Bearer\s+(\S+)$/.exec(String(request.headers.authorization ?? ""));
        const token = match?.[1] ?? "";
        const found = principals[token];
        if (found === undefined) throw new AppError("plugin_unauthorized", 401, "plugin_unauthorized");
        return found;
      },
      requireScope: async (p, scope) => {
        if (!p.scopes.includes(scope)) throw new AppError("plugin_scope_denied", 403, `missing_scope:${scope}`);
      },
    };
    app = createServer({
      service: "plugin-invoker-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    await app.register(async (scope) => {
      scope.register(multipart, { limits: { fileSize: 1024 * 1024, files: 1, fields: 20 } });
      registerPluginRuntimeRoutes(scope as unknown as AppServer, {
        runtimeAuth,
        storagePlugin: unusedStorage,
        querySources: registry,
      });
    });
    await app.ready();
    // Shared active service for both routes tests; test 1 ends back at an empty
    // query_source map and test 2 never mutates it (all requests are rejected).
    qsServiceId = await insertService({ namespaceId: nsRoutes, pluginKey: "qs.plugin", status: "active" });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await app?.close();
    await destroyDb(db);
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("routes: declares, lists, removes query sources; persists capability, outbox and audit", async () => {
    const serviceId = qsServiceId;
    const put = await app.inject({
      method: "PUT",
      url: `${base("sp1")}/query-sources/alpha`,
      headers: { authorization: "Bearer tok-qs" },
      payload: cap("alpha", { description: "SECRET-CAP-DESC" }),
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ name: "alpha" });

    const row = await sql<{ capabilities: Record<string, unknown> }>`
      select capabilities from plugin_services where id = ${serviceId}
    `.execute(db);
    const declared = (row.rows[0]!.capabilities.query_source ?? {}) as Record<string, unknown>;
    expect(Object.keys(declared)).toEqual(["alpha"]);

    const list = await app.inject({
      method: "GET",
      url: `${base("sp1")}/query-sources`,
      headers: { authorization: "Bearer tok-ro" },
    });
    expect(list.statusCode).toBe(200);
    expect(pluginQuerySourceListResponseSchema.safeParse(list.json()).success).toBe(true);
    expect((list.json() as { items: Array<{ name: string }> }).items.map((i) => i.name)).toEqual(["alpha"]);

    const events = await outboxFor(serviceId);
    expect(events).toHaveLength(1);
    expect(events[0]!.event_type).toBe("plugin_query_source.updated");
    expect(events[0]!.payload).toEqual({ plugin_key: "qs.plugin", source_name: "alpha", action: "declared" });

    const declaredAudits = await auditsFor("plugin.query_source.declared");
    expect(declaredAudits).toHaveLength(1);
    const auditAfter = declaredAudits[0]!.after;
    expect(auditAfter).toMatchObject({ plugin_key: "qs.plugin", source_name: "alpha", auth_ref: "tok-qs" });
    expect(JSON.stringify(auditAfter)).not.toContain("SECRET-CAP-DESC");

    const remove = await app.inject({
      method: "DELETE",
      url: `${base("sp1")}/query-sources/alpha`,
      headers: { authorization: "Bearer tok-qs" },
    });
    expect(remove.statusCode).toBe(200);
    expect(remove.json()).toEqual({ removed: true });
    const afterRemove = await sql<{ capabilities: Record<string, unknown> }>`
      select capabilities from plugin_services where id = ${serviceId}
    `.execute(db);
    expect(afterRemove.rows[0]!.capabilities.query_source).toEqual({});
    const removedEvents = await outboxFor(serviceId);
    expect(removedEvents[1]!.payload).toEqual({ plugin_key: "qs.plugin", source_name: "alpha", action: "removed" });
    expect(await auditsFor("plugin.query_source.removed")).toHaveLength(1);
  });

  it("routes: name mismatch, invalid body, missing service, scope and auth failures", async () => {
    const mismatch = await app.inject({
      method: "PUT",
      url: `${base("sp1")}/query-sources/beta`,
      headers: { authorization: "Bearer tok-qs" },
      payload: cap("alpha"),
    });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json()).toMatchObject({ code: "invalid_argument", message: "query_source_name_mismatch" });

    const invalidBody = await app.inject({
      method: "PUT",
      url: `${base("sp1")}/query-sources/gamma`,
      headers: { authorization: "Bearer tok-qs" },
      payload: { name: "gamma" },
    });
    expect(invalidBody.statusCode).toBe(400);
    expect(invalidBody.json().code).toBe("invalid_argument");

    const ghostList = await app.inject({
      method: "GET",
      url: `${base("sp1")}/query-sources`,
      headers: { authorization: "Bearer tok-ghost" },
    });
    expect(ghostList.statusCode).toBe(404);
    expect(ghostList.json().code).toBe("plugin_service_not_found");

    const noScopePut = await app.inject({
      method: "PUT",
      url: `${base("sp1")}/query-sources/delta`,
      headers: { authorization: "Bearer tok-none" },
      payload: cap("delta"),
    });
    expect(noScopePut.statusCode).toBe(403);
    const roPut = await app.inject({
      method: "DELETE",
      url: `${base("sp1")}/query-sources/delta`,
      headers: { authorization: "Bearer tok-ro" },
    });
    expect(roPut.statusCode).toBe(403);
    const anonymous = await app.inject({ method: "GET", url: `${base("sp1")}/query-sources` });
    expect(anonymous.statusCode).toBe(401);
  });

  it("registry: rejects non-active services, replaces entries, skips malformed stored data", async () => {
    await insertService({
      namespaceId: nsReg,
      pluginKey: "reg.disabled",
      status: "disabled",
    });
    await expect(
      registry.putQuerySource({
        orgId,
        namespaceId: nsReg,
        pluginKey: "reg.disabled",
        name: "alpha",
        capability: cap("alpha"),
      }),
    ).rejects.toMatchObject({ code: "plugin_service_not_found", status: 404 });

    const serviceId = await insertService({
      namespaceId: nsReg,
      pluginKey: "reg.active",
      status: "active",
      capabilities: {
        query_source: { alpha: cap("alpha"), broken: cap("other-name") },
        other: { keep: true },
      },
    });
    const listed = await registry.listQuerySources({ orgId, namespaceId: nsReg, pluginKey: "reg.active" });
    expect(listed.map((c) => c.name)).toEqual(["alpha"]);

    await registry.putQuerySource({
      orgId,
      namespaceId: nsReg,
      pluginKey: "reg.active",
      name: "alpha",
      capability: cap("alpha", { description: "v2" }),
      tokenId: "tok-reg",
    });
    const replaced = await registry.listQuerySources({ orgId, namespaceId: nsReg, pluginKey: "reg.active" });
    expect(replaced).toHaveLength(1);
    expect(replaced[0]!.description).toBe("v2");

    await registry.deleteQuerySource({ orgId, namespaceId: nsReg, pluginKey: "reg.active", name: "alpha" });
    await expect(
      registry.deleteQuerySource({ orgId, namespaceId: nsReg, pluginKey: "reg.active", name: "alpha" }),
    ).rejects.toMatchObject({ code: "query_source_not_found", status: 404 });
    const row = await sql<{ capabilities: Record<string, unknown> }>`
      select capabilities from plugin_services where id = ${serviceId}
    `.execute(db);
    expect(row.rows[0]!.capabilities.other).toEqual({ keep: true });
    // Only the named entry is removed; the malformed `broken` entry stays untouched.
    expect(row.rows[0]!.capabilities.query_source).toEqual({ broken: cap("other-name") });
  });

  it("registry: rejects malformed capability names and unknown services", async () => {
    await expect(
      registry.putQuerySource({
        orgId,
        namespaceId: nsReg,
        pluginKey: "reg.active",
        name: "alpha",
        capability: { name: "alpha", description: "no input_schema" },
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400, message: "invalid_query_source" });
    await expect(
      registry.listQuerySources({ orgId, namespaceId: nsReg, pluginKey: "reg.missing" }),
    ).rejects.toMatchObject({ code: "plugin_service_not_found", status: 404 });
  });

  it("directory: lists valid active declarations sorted, ignores disabled and malformed", async () => {
    await insertService({
      namespaceId: nsDir,
      pluginKey: "dir-a",
      status: "active",
      capabilities: { query_source: { alpha: cap("alpha"), broken: cap("wrong") } },
    });
    await insertService({
      namespaceId: nsDir,
      pluginKey: "dir-b",
      status: "active",
      capabilities: { query_source: { beta: cap("beta") } },
    });
    await insertService({
      namespaceId: nsDir,
      pluginKey: "dir-c",
      status: "disabled",
      capabilities: { query_source: { gamma: cap("gamma") } },
    });
    const directory = new PluginServiceDirectory({ repository: serviceRepository });
    const all = await directory.listQuerySources({ orgId, namespaceId: nsDir });
    expect(all.map((d) => `${d.pluginKey}/${d.capability.name}`)).toEqual(["dir-a/alpha", "dir-b/beta"]);
    expect(all[0]!.endpoint).toBe("http://plugin.invalid");

    const entry = await directory.findActive({ orgId, namespaceId: nsDir, pluginKey: "dir-a" });
    expect(entry?.pluginKey).toBe("dir-a");
    expect(await directory.findActive({ orgId, namespaceId: nsDir, pluginKey: "dir-c" })).toBeUndefined();
    await expect(directory.listQuerySources({ orgId, namespaceId: 0 })).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
      message: "invalid_namespace",
    });
  });

  it("invoker: signs the request, returns the body, audits metadata only", async () => {
    const serviceId = await insertService({
      namespaceId: nsInv,
      pluginKey: "inv.ok",
      status: "active",
      endpointUrl: endpoint,
    });
    const invoker = new PluginServiceInvoker({ db, repository: serviceRepository, callbackSecret: SECRET });
    const before = hits;
    const result = await invoker.invoke({
      orgId,
      namespaceId: nsInv,
      pluginKey: "inv.ok",
      path: "/ok",
      body: { q: "BODY-SENTINEL" },
    });
    expect(result.status).toBe(200);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(hits).toBe(before + 1);

    const last = captures[captures.length - 1]!;
    expect(last.path).toBe("/ok");
    const ts = String(last.headers["x-corekg-timestamp"]);
    const expected = createHmac("sha256", SECRET)
      .update(`${ts}\nPOST\n/ok\n${last.body}`)
      .digest("hex");
    expect(last.headers["x-corekg-signature"]).toBe(expected);
    expect(last.headers["x-corekg-org-id"]).toBe(String(orgId));
    expect(last.headers["x-corekg-namespace-id"]).toBe(String(nsInv));
    expect(last.headers["x-corekg-plugin-key"]).toBe("inv.ok");
    expect(typeof last.headers["x-corekg-request-id"]).toBe("string");
    expect(last.body).toContain("BODY-SENTINEL");
    expect((result.body as { echo: string }).echo).toContain("BODY-SENTINEL");

    const rows = await auditsFor("plugin.service.invoked");
    expect(rows.length).toBeGreaterThan(0);
    const audit = rows[rows.length - 1]!;
    expect(Number(audit.resource_id)).toBe(serviceId);
    expect(audit.after).toMatchObject({ plugin_key: "inv.ok", path: "/ok", status: 200 });
    expect(audit.after.error_code).toBeUndefined();
    expect(typeof audit.after.response_bytes).toBe("number");
    const serialized = JSON.stringify(audit.after);
    expect(serialized).not.toContain("BODY-SENTINEL");
    expect(serialized).not.toContain(SECRET);
  });

  it("invoker: parses text and empty bodies; passes through 4xx", async () => {
    const invoker = new PluginServiceInvoker({ db, repository: serviceRepository, callbackSecret: SECRET });
    await insertService({ namespaceId: nsInv, pluginKey: "inv.text", status: "active", endpointUrl: endpoint });
    const text = await invoker.invoke({ orgId, namespaceId: nsInv, pluginKey: "inv.text", path: "/text", body: {} });
    expect(text.body).toBe("plain-hi");
    const empty = await invoker.invoke({ orgId, namespaceId: nsInv, pluginKey: "inv.text", path: "/empty", body: {} });
    expect(empty.body).toBeNull();
    const notFound = await invoker.invoke({ orgId, namespaceId: nsInv, pluginKey: "inv.text", path: "/gone", body: {} });
    expect(notFound.status).toBe(404);
    expect(notFound.body).toEqual({ code: "gone" });
    const rows = await auditsFor("plugin.service.invoked");
    expect(rows[rows.length - 1]!.after).toMatchObject({ status: 404, path: "/gone" });
  });

  it("invoker: refuses redirects and oversized responses with 502", async () => {
    await insertService({ namespaceId: nsInv, pluginKey: "inv.redir", status: "active", endpointUrl: endpoint });
    const invoker = new PluginServiceInvoker({ db, repository: serviceRepository, callbackSecret: SECRET });
    await expect(
      invoker.invoke({ orgId, namespaceId: nsInv, pluginKey: "inv.redir", path: "/redir", body: {} }),
    ).rejects.toMatchObject({ code: "plugin_redirect", status: 502 });
    const rows = await auditsFor("plugin.service.invoked");
    expect(rows[rows.length - 1]!.after.error_code).toBe("plugin_redirect");

    await expect(
      invoker.invoke({
        orgId,
        namespaceId: nsInv,
        pluginKey: "inv.redir",
        path: "/big",
        body: {},
        maxBytes: 256,
      }),
    ).rejects.toMatchObject({ code: "plugin_response_too_large", status: 502 });
    const bigRows = await auditsFor("plugin.service.invoked");
    expect(bigRows[bigRows.length - 1]!.after.error_code).toBe("plugin_response_too_large");
  });

  it("invoker: maps timeouts to 504 and network failures to 502", async () => {
    await insertService({ namespaceId: nsInv, pluginKey: "inv.slow", status: "active", endpointUrl: endpoint });
    await insertService({
      namespaceId: nsInv,
      pluginKey: "inv.down",
      status: "active",
      endpointUrl: "http://127.0.0.1:1",
    });
    const invoker = new PluginServiceInvoker({ db, repository: serviceRepository, callbackSecret: SECRET });
    await expect(
      invoker.invoke({ orgId, namespaceId: nsInv, pluginKey: "inv.slow", path: "/slow", body: {}, timeoutMs: 60 }),
    ).rejects.toMatchObject({ code: "plugin_timeout", status: 504 });
    const timeoutRows = await auditsFor("plugin.service.invoked");
    expect(timeoutRows[timeoutRows.length - 1]!.after.error_code).toBe("plugin_timeout");

    await expect(
      invoker.invoke({ orgId, namespaceId: nsInv, pluginKey: "inv.down", path: "/ok", body: {} }),
    ).rejects.toMatchObject({ code: "plugin_request_failed", status: 502 });
    const failedRows = await auditsFor("plugin.service.invoked");
    expect(failedRows[failedRows.length - 1]!.after.error_code).toBe("plugin_request_failed");
    expect(failedRows[failedRows.length - 1]!.after.status).toBe(0);
  });

  it("invoker: refuses disabled or unknown services without any HTTP call", async () => {
    await insertService({ namespaceId: nsInv, pluginKey: "inv.off", status: "disabled", endpointUrl: endpoint });
    const invoker = new PluginServiceInvoker({ db, repository: serviceRepository, callbackSecret: SECRET });
    const before = hits;
    await expect(
      invoker.invoke({ orgId, namespaceId: nsInv, pluginKey: "inv.off", path: "/ok", body: {} }),
    ).rejects.toMatchObject({ code: "plugin_disabled", status: 409 });
    const disabledRows = await auditsFor("plugin.service.invoked");
    expect(disabledRows[disabledRows.length - 1]!.after.error_code).toBe("plugin_disabled");
    await expect(
      invoker.invoke({ orgId, namespaceId: nsInv, pluginKey: "inv.nope", path: "/ok", body: {} }),
    ).rejects.toMatchObject({ code: "plugin_service_not_found", status: 404 });
    const missingRows = await auditsFor("plugin.service.invoked");
    expect(missingRows[missingRows.length - 1]!.resource_id).toBeNull();
    expect(missingRows[missingRows.length - 1]!.after.error_code).toBe("plugin_service_not_found");
    expect(hits).toBe(before);
  });

  it("invoker: refuses to call out when the callback secret is missing", async () => {
    const before = hits;
    const invoker = new PluginServiceInvoker({ db, repository: serviceRepository, callbackSecret: "" });
    await expect(
      invoker.invoke({ orgId, namespaceId: nsInv, pluginKey: "inv.ok", path: "/ok", body: {} }),
    ).rejects.toMatchObject({ code: "plugin_callback_secret_missing", status: 500 });
    const rows = await auditsFor("plugin.service.invoked");
    expect(rows[rows.length - 1]!.after.error_code).toBe("plugin_callback_secret_missing");
    expect(hits).toBe(before);
  });

  it("invoker: rejects paths that escape the endpoint origin", async () => {
    await insertService({
      namespaceId: nsInv,
      pluginKey: "inv.escape",
      status: "active",
      endpointUrl: `${endpoint}/base`,
    });
    const invoker = new PluginServiceInvoker({ db, repository: serviceRepository, callbackSecret: SECRET });
    const before = hits;
    await expect(
      invoker.invoke({ orgId, namespaceId: nsInv, pluginKey: "inv.escape", path: "/%2e%2e/%2e%2e", body: {} }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400, message: "invalid_path" });
    expect(hits).toBe(before);
  });

  it("factories: directory and invoker wire against the postgres repository", async () => {
    const directory = createPluginServiceDirectory(db);
    const declarations = await directory.listQuerySources({ orgId, namespaceId: nsDir });
    expect(declarations.map((d) => d.pluginKey)).toEqual(["dir-a", "dir-b"]);

    await insertService({ namespaceId: nsInv, pluginKey: "inv.factory", status: "active", endpointUrl: endpoint });
    const invoker = createPluginServiceInvoker({ db, callbackSecret: SECRET });
    const result = await invoker.invoke({
      orgId,
      namespaceId: nsInv,
      pluginKey: "inv.factory",
      path: "/ok",
      body: { via: "factory" },
    });
    expect(result.status).toBe(200);
  });

  it("repository: findAny prefers active then latest", async () => {
    await insertService({ namespaceId: nsReg, pluginKey: "dup.plugin", status: "disabled" });
    await insertService({ namespaceId: nsReg, pluginKey: "dup.plugin", status: "disabled" });
    const activeId = await insertService({ namespaceId: nsReg, pluginKey: "dup.plugin", status: "active" });
    const found = await serviceRepository.findAny({ orgId, namespaceId: nsReg, pluginKey: "dup.plugin" });
    expect(found?.id).toBe(activeId);
    const locked = await serviceRepository.findActive({ orgId, namespaceId: nsReg, pluginKey: "dup.plugin" });
    expect(locked?.id).toBe(activeId);
    const dir = new PluginServiceDirectory({ repository: serviceRepository });
    expect((await dir.findActive({ orgId, namespaceId: nsReg, pluginKey: "dup.plugin" }))?.pluginKey).toBe("dup.plugin");
  });
});
