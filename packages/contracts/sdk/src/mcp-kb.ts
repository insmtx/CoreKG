import type { McpToolDefinition } from "./mcp.js";

const objectOf = (input: unknown): Record<string, unknown> =>
  typeof input === "object" && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};

const requiredString = (body: Record<string, unknown>, key: string): string => {
  const value = body[key];
  if (typeof value !== "string" || value === "") {
    throw new Error(`${key}_required`);
  }
  return value;
};

const stringList = (value: unknown): string[] => {
  if (typeof value === "string" && value !== "") return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item !== "");
};

/** Minimal public knowledge tools exposed at `/api/mcp`. */
export function createKbMcpTools(): McpToolDefinition[] {
  return [
    {
      name: "kb_list_forest",
      description: "List knowledge forests visible to the caller.",
      inputSchema: { type: "object", properties: {} },
      readOnly: true,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.requestApi("/forest", {
          method: "GET",
          query: {
            ...(typeof body.cursor === "string" ? { cursor: body.cursor } : {}),
            ...(typeof body.limit === "number" ? { limit: body.limit } : {}),
          },
        });
      },
    },
    {
      name: "kb_upload",
      description:
        "Upload one file to a forest. Provide filename and content_base64 (or UTF-8 content).",
      inputSchema: {
        type: "object",
        required: ["forest_id", "filename"],
        properties: {
          forest_id: { type: "string" },
          filename: { type: "string" },
          mime_type: { type: "string" },
          content_base64: { type: "string" },
          content: { type: "string" },
        },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        const forestId = requiredString(body, "forest_id");
        const filename = requiredString(body, "filename");
        const mimeType =
          typeof body.mime_type === "string" && body.mime_type !== ""
            ? body.mime_type
            : "application/octet-stream";
        const bytes =
          typeof body.content_base64 === "string"
            ? Uint8Array.from(atob(body.content_base64), (char) => char.charCodeAt(0))
            : new TextEncoder().encode(typeof body.content === "string" ? body.content : "");
        const form = new FormData();
        form.append("file", new Blob([bytes], { type: mimeType }), filename);
        return client.requestFormApi(`/forest/${encodeURIComponent(forestId)}/file`, form);
      },
    },
    {
      name: "kb_search",
      description: "Search one or more forests and return passages with page range and heading path.",
      inputSchema: {
        type: "object",
        required: ["query"],
        properties: {
          forest_id: { type: "string" },
          forest_ids: { type: "array", items: { type: "string" } },
          query: { type: "string" },
          top_k: { type: "integer", minimum: 1, maximum: 100 },
          mode: { type: "string", enum: ["semantic", "exact"] },
        },
      },
      readOnly: true,
      handler: (client, input) => {
        const body = objectOf(input);
        const forestIds = [
          ...stringList(body.forest_ids),
          ...(typeof body.forest_id === "string" && body.forest_id !== "" ? [body.forest_id] : []),
        ];
        return client.requestApi("/search", {
          method: "POST",
          body: {
            forest_ids: [...new Set(forestIds)],
            query: requiredString(body, "query"),
            ...(typeof body.top_k === "number" ? { top_k: body.top_k } : {}),
            ...(typeof body.mode === "string" ? { mode: body.mode } : {}),
          },
        });
      },
    },
    {
      name: "kb_read_chunk",
      description: "Read indexed chunks of a file (paginated, with heading path and page range).",
      inputSchema: {
        type: "object",
        required: ["file_id"],
        properties: {
          file_id: { type: "string" },
          version_id: { type: "string" },
          chunk_id: { type: "string" },
          cursor: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 200 },
        },
      },
      readOnly: true,
      handler: (client, input) => {
        const body = objectOf(input);
        const fileId = requiredString(body, "file_id");
        return client.requestApi(`/file/${encodeURIComponent(fileId)}/chunk`, {
          method: "GET",
          query: {
            ...(typeof body.version_id === "string" ? { version_id: body.version_id } : {}),
            ...(typeof body.chunk_id === "string" ? { chunk_id: body.chunk_id } : {}),
            ...(typeof body.cursor === "string" ? { cursor: body.cursor } : {}),
            ...(typeof body.limit === "number" ? { limit: body.limit } : {}),
          },
        });
      },
    },
    {
      name: "kb_locate",
      description: "Locate a chunk in its file: page range, heading path and original position.",
      inputSchema: {
        type: "object",
        required: ["file_id", "chunk_id"],
        properties: { file_id: { type: "string" }, chunk_id: { type: "string" } },
      },
      readOnly: true,
      handler: async (client, input) => {
        const body = objectOf(input);
        const fileId = requiredString(body, "file_id");
        const chunkId = requiredString(body, "chunk_id");
        const result = await client.requestApi<{
          version_id?: string;
          items?: Array<Record<string, unknown>>;
        }>(`/file/${encodeURIComponent(fileId)}/chunk`, {
          method: "GET",
          query: { chunk_id: chunkId, limit: 1 },
        });
        return {
          file_id: fileId,
          chunk_id: chunkId,
          version_id: result.version_id ?? null,
          location: result.items?.[0] ?? null,
        };
      },
    },
  ];
}
