import { describe, expect, it, vi } from "vitest";
import { AppError, createApplication, type Application } from "@corekg/framework";
import { createMcpModule } from "../src/mcp/module.js";

const BASE_URLS = {
  COREKG_BASE_URL: "http://corekg.test",
  INSGRAPH_BASE_URL: "http://insgraph.test",
};

function makeApp(fetchImpl: typeof fetch): Application {
  return createApplication({
    config: {
      service: "mcp-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    },
    modules: [
      createMcpModule({
        authenticator: {
          async authenticate(request) {
            if (request.headers.authorization !== "Bearer test-key") {
              throw new AppError("unauthenticated", 401, "unauthenticated");
            }
          },
        },
        env: BASE_URLS,
        fetch: fetchImpl,
      }),
    ],
  });
}

function rpcBody(method: string, params: unknown, id = 1): Record<string, unknown> {
  return { jsonrpc: "2.0", id, method, params };
}

const HEADERS = {
  authorization: "Bearer test-key",
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

async function rpc(
  app: Application,
  method: string,
  params: unknown,
  id = 1,
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const response = await app.app.inject({
    method: "POST",
    url: "/v3/mcp",
    headers: HEADERS,
    payload: rpcBody(method, params, id),
  });
  return { statusCode: response.statusCode, body: response.json() as Record<string, unknown> };
}

describe("MCP streamable HTTP server", () => {
  it("initializes the server", async () => {
    const app = makeApp(async () => new Response("{}"));
    const { body } = await rpc(app, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    });

    expect(body.result).toMatchObject({
      serverInfo: { name: "corekg-mcp-server" },
    });
    await app.close();
  });

  it("lists 26 tools and marks writes", async () => {
    const app = makeApp(async () => new Response("{}"));
    const { body } = await rpc(app, "tools/list", {});
    const result = body.result as { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> };

    expect(result.tools).toHaveLength(26);
    expect(result.tools.find((tool) => tool.name === "search")?.annotations?.readOnlyHint).toBe(true);
    expect(result.tools.find((tool) => tool.name === "create_forest")?.annotations?.readOnlyHint).toBe(
      false,
    );
    await app.close();
  });

  it("forwards search to corekg with the caller's token", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const app = makeApp(fetchImpl);
    const { body } = await rpc(app, "tools/call", {
      name: "search",
      arguments: { space_public_ids: ["spc1"], query: "hello" },
    });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(new URL(url).pathname).toBe("/v3/retrieval/query");
    expect(new URL(url).host).toBe("corekg.test");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-key");
    const result = body.result as { content: Array<{ text: string }> };
    expect(JSON.parse(result.content[0]!.text)).toEqual({ items: [] });
    await app.close();
  });

  it("forwards graph queries to insgraph", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ nodes: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const app = makeApp(fetchImpl);
    await rpc(app, "tools/call", {
      name: "query_graph",
      arguments: { space_public_ids: ["spc1"], start: { type: "entity", public_id: "ent1" } },
    });

    const [url] = fetchImpl.mock.calls[0] as unknown as [URL];
    expect(new URL(url).host).toBe("insgraph.test");
    await app.close();
  });

  it("rejects an unauthenticated call before proxying", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}"));
    const app = makeApp(fetchImpl);
    const response = await app.app.inject({
      method: "POST",
      url: "/v3/mcp",
      headers: { ...HEADERS, authorization: "" },
      payload: rpcBody("tools/list", {}),
    });
    expect(response.statusCode).toBe(401);
    expect(fetchImpl).not.toHaveBeenCalled();
    await app.close();
  });
});
