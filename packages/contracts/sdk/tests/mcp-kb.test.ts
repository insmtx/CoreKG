import { describe, expect, it, vi } from "vitest";
import type { CoreKgClient } from "../src/client.js";
import { createKbMcpTools } from "../src/mcp-kb.js";

function fakeClient() {
  const requestApi = vi.fn(async () => ({ ok: true }));
  const requestFormApi = vi.fn(async () => ({ items: [] }));
  return { requestApi, requestFormApi } as unknown as CoreKgClient & {
    requestApi: ReturnType<typeof vi.fn>;
    requestFormApi: ReturnType<typeof vi.fn>;
  };
}

describe("createKbMcpTools", () => {
  it("registers exactly the five public kb_* tools", () => {
    expect(createKbMcpTools().map((tool) => tool.name)).toEqual([
      "kb_list_forest",
      "kb_upload",
      "kb_search",
      "kb_read_chunk",
      "kb_locate",
    ]);
  });

  it("marks only kb_upload as a write tool", () => {
    for (const tool of createKbMcpTools()) {
      expect(tool.readOnly).toBe(tool.name !== "kb_upload");
    }
  });

  it("maps kb_list_forest and kb_search onto the /api facade", async () => {
    const client = fakeClient();
    const list = createKbMcpTools().find((tool) => tool.name === "kb_list_forest");
    await list?.handler(client, {});
    expect(client.requestApi).toHaveBeenCalledWith("/forest", {
      method: "GET",
      query: {},
    });
    const search = createKbMcpTools().find((tool) => tool.name === "kb_search");
    await search?.handler(client, {
      forest_id: "forest1",
      query: "hello",
      top_k: 5,
      mode: "exact",
    });
    expect(client.requestApi).toHaveBeenCalledWith("/search", {
      method: "POST",
      body: {
        forest_ids: ["forest1"],
        query: "hello",
        top_k: 5,
        mode: "exact",
      },
    });
  });

  it("locates a chunk through the chunk listing endpoint", async () => {
    const client = fakeClient();
    client.requestApi.mockResolvedValue({ version_id: "v1", items: [{ chunk_id: "c1" }] });
    const locate = createKbMcpTools().find((tool) => tool.name === "kb_locate");
    const result = await locate?.handler(client, { file_id: "f1", chunk_id: "c1" });
    expect(client.requestApi).toHaveBeenCalledWith("/file/f1/chunk", {
      method: "GET",
      query: { chunk_id: "c1", limit: 1 },
    });
    expect(result).toEqual({
      file_id: "f1",
      chunk_id: "c1",
      version_id: "v1",
      location: { chunk_id: "c1" },
    });
  });
});
