import { describe, expect, it, vi } from "vitest";
import type { CoreKgClient } from "../src/client.js";
import { createMcpTools } from "../src/mcp.js";

const NAMES = [
  "batch_get_chat_info",
  "batch_get_file",
  "batch_get_forest",
  "chat_completions",
  "create_chat",
  "create_chat_message",
  "create_dir",
  "create_forest",
  "db_describe",
  "db_execute",
  "db_list_connections",
  "db_query",
  "db_request_access",
  "db_request_status",
  "delete_chat",
  "delete_forest",
  "delete_path",
  "get_evidence",
  "get_file_chunks",
  "list_chat_messages",
  "list_file",
  "list_forest",
  "preview_file_url",
  "query_facts",
  "query_graph",
  "rename_path",
  "resolve_context",
  "retrieve",
  "search",
  "update_chat_name",
  "update_forest",
  "upload_file",
];

const WRITE = new Set([
  "chat_completions",
  "create_chat",
  "create_chat_message",
  "create_dir",
  "create_forest",
  "db_execute",
  "delete_chat",
  "delete_forest",
  "delete_path",
  "rename_path",
  "update_chat_name",
  "update_forest",
  "upload_file",
]);

function fakeClient() {
  const request = vi.fn(async () => ({ ok: true }));
  const requestForm = vi.fn(async () => ({ ok: true }));
  return { request, requestForm } as unknown as CoreKgClient;
}

describe("createMcpTools", () => {
  it("registers exactly the 32 documented tools", () => {
    const names = createMcpTools()
      .map((tool) => tool.name)
      .sort();
    expect(names).toEqual(NAMES);
  });

  it("marks only mutating tools as write", () => {
    for (const tool of createMcpTools()) {
      expect(tool.readOnly).toBe(!WRITE.has(tool.name));
    }
  });

  it("sends search to the retrieval query route", async () => {
    const client = fakeClient();
    const tool = createMcpTools().find((entry) => entry.name === "search");
    await tool?.handler(client, { namespace_ids: ["spc1"], query: "hello" });

    expect(client.request).toHaveBeenCalledWith("corekg", "/retrieval/query", {
      method: "POST",
      body: { namespace_ids: ["spc1"], query: "hello" },
    });
  });

  it("gets evidence by public id", async () => {
    const client = fakeClient();
    const tool = createMcpTools().find((entry) => entry.name === "get_evidence");
    await tool?.handler(client, { public_id: "ev1" });

    expect(client.request).toHaveBeenCalledWith("corekg", "/evidences/ev1", {
      method: "GET",
    });
  });

  it("uploads a base64 file as multipart", async () => {
    const client = fakeClient();
    const tool = createMcpTools().find((entry) => entry.name === "upload_file");
    await tool?.handler(client, {
      namespace_id: "spc1",
      file_name: "a.txt",
      file_base64: Buffer.from("hello").toString("base64"),
    });

    expect(client.requestForm).toHaveBeenCalledWith("corekg", "/documents", expect.any(FormData));
  });

  it("routes database tools to the agent routes", async () => {
    const client = fakeClient();
    const tools = createMcpTools();
    const tool = (name: string) => tools.find((entry) => entry.name === name);

    await tool("db_list_connections")?.handler(client, { namespace_id: "ns1" });
    expect(client.request).toHaveBeenLastCalledWith("corekg", "/database/connections", {
      method: "GET",
      query: { namespace_id: "ns1" },
    });

    await tool("db_describe")?.handler(client, {
      connection: "conn1",
      table: "orders",
      search: "ord",
      offset: 10,
    });
    expect(client.request).toHaveBeenLastCalledWith("corekg", "/database/describe", {
      method: "POST",
      body: { connection: "conn1", table: "orders", search: "ord", offset: 10 },
    });

    await tool("db_query")?.handler(client, {
      connection: "conn1",
      sql: "select id from orders where id = $1",
      params: ["9007199254740993"],
    });
    expect(client.request).toHaveBeenLastCalledWith("corekg", "/database/query", {
      method: "POST",
      body: {
        connection: "conn1",
        sql: "select id from orders where id = $1",
        params: ["9007199254740993"],
      },
    });

    await tool("db_execute")?.handler(client, {
      connection: "conn1",
      sql: "update orders set amount = $1",
      params: [12],
    });
    expect(client.request).toHaveBeenLastCalledWith("corekg", "/database/execute", {
      method: "POST",
      body: { connection: "conn1", sql: "update orders set amount = $1", params: [12] },
    });

    await tool("db_request_access")?.handler(client, {
      namespace_id: "ns1",
      reason: "sync",
      sql: "select id from orders",
      params: [1],
    });
    expect(client.request).toHaveBeenLastCalledWith("corekg", "/database/access-requests", {
      method: "POST",
      body: {
        namespace_id: "ns1",
        reason: "sync",
        sql: "select id from orders",
        params: [1],
      },
    });

    await tool("db_request_status")?.handler(client, { request: "req1" });
    expect(client.request).toHaveBeenLastCalledWith(
      "corekg",
      "/database/access-requests/req1",
      { method: "GET" },
    );
  });

  it("exposes the documented database input schemas", () => {
    const tools = new Map(createMcpTools().map((entry) => [entry.name, entry]));
    expect(Object.keys(tools.get("db_list_connections")?.inputSchema.properties as object)).toEqual([
      "namespace_id",
    ]);
    expect(tools.get("db_describe")?.inputSchema.required).toEqual(["connection"]);
    expect(tools.get("db_query")?.inputSchema.required).toEqual(["connection", "sql"]);
    expect(tools.get("db_execute")?.inputSchema.required).toEqual(["connection", "sql"]);
    expect(tools.get("db_request_access")?.inputSchema.required).toEqual([
      "namespace_id",
      "reason",
    ]);
    expect(tools.get("db_request_status")?.inputSchema.required).toEqual(["request"]);
  });
})
