import type {
  ContextResolveRequest,
  FactListQuery,
  GraphQueryRequest,
  RetrievalQueryRequest,
} from "@corekg/contracts";
import type { CoreKgClient } from "./client.js";
import { resolveContext } from "./context.js";
import { listFacts } from "./fact.js";
import { queryGraph } from "./graph.js";
import { retrieve } from "./retrieval.js";

/**
 * Tool inputs are public ids, matching the `/v3` HTTP contracts. An MCP server
 * registers these; nothing here opens a database connection.
 */
export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** False for anything that mutates knowledge; transports use it to gate writes. */
  readOnly: boolean;
  handler: (client: CoreKgClient, input: unknown) => Promise<unknown>;
}

const spaceIds = {
  type: "array",
  items: { type: "string" },
  minItems: 1,
  maxItems: 50,
};

const id = { type: "string" };
const idList = { type: "array", items: { type: "string" }, minItems: 1 };
const limit = { type: "integer", minimum: 1, maximum: 100 };
const cursor = { type: "string" };

export function createMcpTools(): McpToolDefinition[] {
  return [
    // ---- forest / space ----
    {
      name: "list_forest",
      description: "List the caller's knowledge spaces.",
      inputSchema: {
        type: "object",
        properties: { cursor, limit },
      },
      readOnly: true,
      handler: (client, input) =>
        client.request("corekg", "/spaces", { method: "GET", query: queryOf(input) }),
    },
    {
      name: "batch_get_forest",
      description: "Fetch several knowledge spaces by public id.",
      inputSchema: {
        type: "object",
        required: ["space_public_ids"],
        properties: { space_public_ids: idList },
      },
      readOnly: true,
      handler: async (client, input) =>
        Promise.all(
          stringsOf(input, "space_public_ids").map((publicId) =>
            client.request("corekg", `/spaces/${encodeURIComponent(publicId)}`, {
              method: "GET",
            }),
          ),
        ),
    },
    {
      name: "create_forest",
      description: "Create a knowledge space under a workspace.",
      inputSchema: {
        type: "object",
        required: ["workspace", "name"],
        properties: {
          workspace: id,
          name: { type: "string" },
          description: { type: "string" },
          type: { type: "string", enum: ["file", "data"] },
        },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", "/spaces", {
          method: "POST",
          body: {
            workspace: requiredString(body, "workspace"),
            name: requiredString(body, "name"),
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            ...(typeof body.type === "string" ? { type: body.type } : {}),
          },
        });
      },
    },
    {
      name: "update_forest",
      description: "Rename or re-describe a knowledge space.",
      inputSchema: {
        type: "object",
        required: ["space_public_id"],
        properties: {
          space_public_id: id,
          name: { type: "string" },
          description: { type: "string" },
        },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", `/spaces/${encodeURIComponent(requiredString(body, "space_public_id"))}`, {
          method: "PATCH",
          body: {
            ...(typeof body.name === "string" ? { name: body.name } : {}),
            ...(typeof body.description === "string" ? { description: body.description } : {}),
          },
        });
      },
    },
    {
      name: "delete_forest",
      description: "Archive a knowledge space.",
      inputSchema: {
        type: "object",
        required: ["space_public_id"],
        properties: { space_public_id: id },
      },
      readOnly: false,
      handler: (client, input) =>
        client.request("corekg", `/spaces/${encodeURIComponent(requiredString(objectOf(input), "space_public_id"))}`, {
          method: "DELETE",
        }),
    },

    // ---- file / document ----
    {
      name: "list_file",
      description: "List documents in a knowledge space.",
      inputSchema: {
        type: "object",
        required: ["space_id"],
        properties: {
          space_id: id,
          parent_id: id,
          q: { type: "string" },
          cursor,
          limit,
        },
      },
      readOnly: true,
      handler: (client, input) =>
        client.request("corekg", "/documents", { method: "GET", query: queryOf(input) }),
    },
    {
      name: "batch_get_file",
      description: "Fetch several documents by public id.",
      inputSchema: {
        type: "object",
        required: ["document_public_ids"],
        properties: { document_public_ids: idList },
      },
      readOnly: true,
      handler: async (client, input) =>
        Promise.all(
          stringsOf(input, "document_public_ids").map((publicId) =>
            client.request("corekg", `/documents/${encodeURIComponent(publicId)}`, {
              method: "GET",
            }),
          ),
        ),
    },
    {
      name: "get_file_chunks",
      description: "List a document version's passages (chunks).",
      inputSchema: {
        type: "object",
        required: ["document_public_id"],
        properties: {
          document_public_id: id,
          version_id: id,
          cursor,
          limit,
        },
      },
      readOnly: true,
      handler: (client, input) => {
        const body = objectOf(input);
        const documentId = encodeURIComponent(requiredString(body, "document_public_id"));
        return client.request("corekg", `/documents/${documentId}/passages`, {
          method: "GET",
          query: queryOf(body),
        });
      },
    },
    {
      name: "upload_file",
      description: "Upload a base64 file as a new document version.",
      inputSchema: {
        type: "object",
        required: ["space_id", "file_name", "file_base64"],
        properties: {
          space_id: id,
          parent_id: id,
          file_name: { type: "string" },
          file_base64: { type: "string" },
          title: { type: "string" },
        },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        const form = new FormData();
        form.set("space_id", requiredString(body, "space_id"));
        if (typeof body.parent_id === "string") form.set("parent_id", body.parent_id);
        if (typeof body.title === "string") form.set("title", body.title);
        const bytes = Buffer.from(requiredString(body, "file_base64"), "base64");
        form.set(
          "file",
          new Blob([bytes], { type: "application/octet-stream" }),
          requiredString(body, "file_name"),
        );
        return client.requestForm("corekg", "/documents", form);
      },
    },
    {
      name: "preview_file_url",
      description: "Get a time-limited preview URL for one document version.",
      inputSchema: {
        type: "object",
        required: ["document_public_id", "version_no"],
        properties: {
          document_public_id: id,
          version_no: { type: "integer", minimum: 1 },
          expires: { type: "integer", minimum: 30, maximum: 3600 },
        },
      },
      readOnly: true,
      handler: (client, input) => {
        const body = objectOf(input);
        const documentId = encodeURIComponent(requiredString(body, "document_public_id"));
        const versionNo = requiredInteger(body, "version_no");
        return client.request(
          "corekg",
          `/documents/${documentId}/versions/${versionNo}/preview-url`,
          { method: "GET", query: queryOf(body) },
        );
      },
    },

    // ---- directory / node ----
    {
      name: "create_dir",
      description: "Create a folder inside a knowledge space.",
      inputSchema: {
        type: "object",
        required: ["space_id", "name"],
        properties: { space_id: id, parent_id: id, name: { type: "string" } },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", "/nodes", {
          method: "POST",
          body: {
            space_id: requiredString(body, "space_id"),
            name: requiredString(body, "name"),
            is_dir: true,
            ...(typeof body.parent_id === "string" ? { parent_id: body.parent_id } : {}),
          },
        });
      },
    },
    {
      name: "rename_path",
      description: "Rename a file or folder.",
      inputSchema: {
        type: "object",
        required: ["node_public_id", "name"],
        properties: { node_public_id: id, name: { type: "string" } },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request(
          "corekg",
          `/nodes/${encodeURIComponent(requiredString(body, "node_public_id"))}`,
          { method: "PATCH", body: { name: requiredString(body, "name") } },
        );
      },
    },
    {
      name: "delete_path",
      description: "Delete files or folders by public id.",
      inputSchema: {
        type: "object",
        required: ["node_public_ids"],
        properties: { node_public_ids: idList },
      },
      readOnly: false,
      handler: async (client, input) =>
        Promise.all(
          stringsOf(input, "node_public_ids").map((publicId) =>
            client.request("corekg", `/nodes/${encodeURIComponent(publicId)}`, {
              method: "DELETE",
            }),
          ),
        ),
    },

    // ---- chat ----
    {
      name: "create_chat",
      description: "Create a chat session over one or more spaces.",
      inputSchema: {
        type: "object",
        required: ["space_public_ids"],
        properties: {
          space_public_ids: spaceIds,
          title: { type: "string" },
          mode: { type: "string", enum: ["forest", "direct", "excel", "forest_agent"] },
        },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", "/chat/sessions", {
          method: "POST",
          body: {
            space_public_ids: stringsOf(body, "space_public_ids"),
            ...(typeof body.title === "string" ? { title: body.title } : {}),
            ...(typeof body.mode === "string" ? { mode: body.mode } : {}),
          },
        });
      },
    },
    {
      name: "batch_get_chat_info",
      description: "Fetch several chat sessions by public id.",
      inputSchema: {
        type: "object",
        required: ["session_public_ids"],
        properties: { session_public_ids: idList },
      },
      readOnly: true,
      handler: async (client, input) =>
        Promise.all(
          stringsOf(input, "session_public_ids").map((publicId) =>
            client.request("corekg", `/chat/sessions/${encodeURIComponent(publicId)}`, {
              method: "GET",
            }),
          ),
        ),
    },
    {
      name: "update_chat_name",
      description: "Rename a chat session.",
      inputSchema: {
        type: "object",
        required: ["session_public_id", "name"],
        properties: { session_public_id: id, name: { type: "string" } },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request(
          "corekg",
          `/chat/sessions/${encodeURIComponent(requiredString(body, "session_public_id"))}`,
          { method: "PATCH", body: { title: requiredString(body, "name") } },
        );
      },
    },
    {
      name: "delete_chat",
      description: "Delete a chat session.",
      inputSchema: {
        type: "object",
        required: ["session_public_id"],
        properties: { session_public_id: id },
      },
      readOnly: false,
      handler: (client, input) =>
        client.request(
          "corekg",
          `/chat/sessions/${encodeURIComponent(requiredString(objectOf(input), "session_public_id"))}`,
          { method: "DELETE" },
        ),
    },
    {
      name: "create_chat_message",
      description: "Ask a question in an existing chat session.",
      inputSchema: {
        type: "object",
        required: ["session_public_id", "content"],
        properties: { session_public_id: id, content: { type: "string" } },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request(
          "corekg",
          `/chat/sessions/${encodeURIComponent(requiredString(body, "session_public_id"))}/messages`,
          { method: "POST", body: { question: requiredString(body, "content") } },
        );
      },
    },
    {
      name: "list_chat_messages",
      description: "List the messages of a chat session.",
      inputSchema: {
        type: "object",
        required: ["session_public_id"],
        properties: { session_public_id: id, before_id: id, limit },
      },
      readOnly: true,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request(
          "corekg",
          `/chat/sessions/${encodeURIComponent(requiredString(body, "session_public_id"))}/messages`,
          { method: "GET", query: queryOf(body) },
        );
      },
    },
    {
      name: "chat_completions",
      description: "OpenAI-compatible chat completion, optionally grounded in spaces.",
      inputSchema: {
        type: "object",
        required: ["messages"],
        properties: {
          messages: {
            type: "array",
            items: {
              type: "object",
              required: ["role", "content"],
              properties: { role: { type: "string" }, content: { type: "string" } },
            },
          },
          space_public_ids: spaceIds,
          mode: { type: "string" },
          model: { type: "string" },
        },
      },
      readOnly: false,
      handler: (client, input) =>
        client.request("corekg", "/chat/completions", { method: "POST", body: objectOf(input) }),
    },

    // ---- search ----
    {
      name: "search",
      description: "Search knowledge spaces and return ranked passages.",
      inputSchema: {
        type: "object",
        required: ["space_public_ids", "query"],
        properties: {
          space_public_ids: spaceIds,
          query: { type: "string" },
          top_k: { type: "integer" },
        },
      },
      readOnly: true,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", "/retrieval/query", {
          method: "POST",
          body: {
            space_public_ids: stringsOf(body, "space_public_ids"),
            query: requiredString(body, "query"),
            ...(typeof body.top_k === "number" ? { top_k: body.top_k } : {}),
          },
        });
      },
    },

    // ---- v3-only tools ----
    {
      name: "retrieve",
      description: "Search the caller's knowledge spaces and return passages with evidence.",
      inputSchema: {
        type: "object",
        required: ["space_public_ids", "query"],
        properties: {
          space_public_ids: spaceIds,
          query: { type: "string" },
          mode: { type: "string", enum: ["fast", "adaptive", "agentic"] },
          top_k: { type: "integer" },
          include_evidence: { type: "boolean" },
        },
      },
      readOnly: true,
      handler: (client, input) => retrieve(client, input as RetrievalQueryRequest),
    },
    {
      name: "resolve_context",
      description: "Assemble a token-bounded context for a task from the caller's spaces.",
      inputSchema: {
        type: "object",
        required: ["space_public_ids", "task"],
        properties: {
          space_public_ids: spaceIds,
          task: {
            type: "object",
            required: ["type"],
            properties: {
              type: { type: "string", enum: ["qa", "after_sales"] },
              subjects: {
                type: "array",
                items: {
                  type: "object",
                  required: ["type", "name"],
                  properties: { type: { type: "string" }, name: { type: "string" } },
                },
              },
              requirements: { type: "array", items: { type: "string", enum: ["passage"] } },
            },
          },
          max_tokens: { type: "integer" },
        },
      },
      readOnly: true,
      handler: (client, input) => resolveContext(client, input as ContextResolveRequest),
    },
    {
      name: "query_graph",
      description: "Traverse published nodes and relations inside one graph.",
      inputSchema: {
        type: "object",
        required: ["graph", "start"],
        properties: {
          graph: { type: "string" },
          start: { type: "string" },
          depth: { type: "integer", minimum: 1, maximum: 3 },
          direction: { type: "string", enum: ["out", "in", "both"] },
          edge_type_id: { type: "integer" },
          limit: { type: "integer", minimum: 1, maximum: 500 },
          as_of: { type: "string", format: "date-time" },
        },
      },
      readOnly: true,
      handler: (client, input) => {
        const { graph, ...request } = input as GraphQueryRequest & { graph: string };
        return queryGraph(client, graph, request);
      },
    },
    {
      name: "query_facts",
      description: "List published facts for a space, optionally narrowed by subject or time.",
      inputSchema: {
        type: "object",
        required: ["space_id"],
        properties: {
          space_id: { type: "string" },
          subject_id: { type: "string" },
          predicate: { type: "string" },
          as_of: { type: "string", format: "date-time" },
          cursor: { type: "string" },
          limit: { type: "integer" },
        },
      },
      readOnly: true,
      handler: (client, input) => listFacts(client, input as FactListQuery),
    },
    {
      name: "get_evidence",
      description: "Fetch one evidence record by public id.",
      inputSchema: {
        type: "object",
        required: ["public_id"],
        properties: { public_id: id },
      },
      readOnly: true,
      handler: (client, input) =>
        client.request(
          "corekg",
          `/evidences/${encodeURIComponent(requiredString(objectOf(input), "public_id"))}`,
          { method: "GET" },
        ),
    },
  ];
}

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function requiredString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value === "") {
    throw new Error(`${key} is required`);
  }
  return value;
}

function requiredInteger(body: Record<string, unknown>, key: string): number {
  const value = body[key];
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed)) {
    throw new Error(`${key} must be an integer`);
  }
  return parsed;
}

function stringsOf(value: unknown, key: string): string[] {
  const list = objectOf(value)[key];
  if (!Array.isArray(list)) {
    return [];
  }
  return list.filter((item): item is string => typeof item === "string" && item !== "");
}

/** Drops undefined/null and keeps only scalar query values. */
function queryOf(value: unknown): Record<string, string | number> {
  const body = objectOf(value);
  const query: Record<string, string | number> = {};
  for (const [key, item] of Object.entries(body)) {
    if (typeof item === "string" || typeof item === "number") {
      query[key] = item;
    }
  }
  return query;
}
