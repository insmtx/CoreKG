import type {
  ContextResolveRequest,
  FactListQuery,
  GraphQueryRequest,
  RetrievalQueryRequest,
} from "@corekg/contracts";
import type { CoreKgClient } from "./client.js";
import { resolveContext } from "./context.js";
import { getEvidence } from "./evidence.js";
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

const namespaceIds = {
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
      description: "List the caller's knowledge namespaces.",
      inputSchema: {
        type: "object",
        properties: { cursor, limit },
      },
      readOnly: true,
      handler: (client, input) =>
        client.request("corekg", "/namespaces", { method: "GET", query: queryOf(input) }),
    },
    {
      name: "batch_get_forest",
      description: "Fetch several knowledge namespaces by public id.",
      inputSchema: {
        type: "object",
        required: ["namespace_ids"],
        properties: { namespace_ids: idList },
      },
      readOnly: true,
      handler: async (client, input) =>
        Promise.all(
          stringsOf(input, "namespace_ids").map((publicId) =>
            client.request("corekg", `/namespaces/${encodeURIComponent(publicId)}`, {
              method: "GET",
            }),
          ),
        ),
    },
    {
      name: "create_forest",
      description: "Create a knowledge namespace.",
      inputSchema: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string" },
          description: { type: "string" },
        },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", "/namespaces", {
          method: "POST",
          body: {
            name: requiredString(body, "name"),
            ...(typeof body.description === "string" ? { description: body.description } : {}),
          },
        });
      },
    },
    {
      name: "update_forest",
      description: "Rename or re-describe a knowledge namespace.",
      inputSchema: {
        type: "object",
        required: ["namespace_id"],
        properties: {
          namespace_id: id,
          name: { type: "string" },
          description: { type: "string" },
        },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", `/namespaces/${encodeURIComponent(requiredString(body, "namespace_id"))}`, {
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
      description: "Archive a knowledge namespace.",
      inputSchema: {
        type: "object",
        required: ["namespace_id"],
        properties: { namespace_id: id },
      },
      readOnly: false,
      handler: (client, input) =>
        client.request("corekg", `/namespaces/${encodeURIComponent(requiredString(objectOf(input), "namespace_id"))}`, {
          method: "DELETE",
        }),
    },

    // ---- file / document ----
    {
      name: "list_file",
      description: "List documents in a knowledge namespace.",
      inputSchema: {
        type: "object",
        required: ["namespace_id"],
        properties: {
          namespace_id: id,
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
        required: ["namespace_id", "file_name", "file_base64"],
        properties: {
          namespace_id: id,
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
        form.set("namespace_id", requiredString(body, "namespace_id"));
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
      description: "Create a folder inside a knowledge namespace.",
      inputSchema: {
        type: "object",
        required: ["namespace_id", "name"],
        properties: { namespace_id: id, parent_id: id, name: { type: "string" } },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", "/nodes", {
          method: "POST",
          body: {
            namespace_id: requiredString(body, "namespace_id"),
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
      description: "Create a chat session over one or more namespaces.",
      inputSchema: {
        type: "object",
        required: ["namespace_ids"],
        properties: {
          namespace_ids: namespaceIds,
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
            namespace_ids: stringsOf(body, "namespace_ids"),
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
          namespace_ids: namespaceIds,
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
      description: "Search knowledge namespaces and return ranked passages.",
      inputSchema: {
        type: "object",
        required: ["namespace_ids", "query"],
        properties: {
          namespace_ids: namespaceIds,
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
            namespace_ids: stringsOf(body, "namespace_ids"),
            query: requiredString(body, "query"),
            ...(typeof body.top_k === "number" ? { top_k: body.top_k } : {}),
          },
        });
      },
    },

    // ---- v3-only tools ----
    {
      name: "retrieve",
      description: "Search the caller's knowledge namespaces and return passages with evidence.",
      inputSchema: {
        type: "object",
        required: ["namespace_ids", "query"],
        properties: {
          namespace_ids: namespaceIds,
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
      description: "Assemble a token-bounded context for a task from the caller's namespaces.",
      inputSchema: {
        type: "object",
        required: ["namespace_ids", "task"],
        properties: {
          namespace_ids: namespaceIds,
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
        required: ["namespace_id"],
        properties: {
          namespace_id: { type: "string" },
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
        getEvidence(client, requiredString(objectOf(input), "public_id")),
    },

    // ---- database ----
    {
      name: "db_list_connections",
      description: "List database connections the API key may access.",
      inputSchema: {
        type: "object",
        properties: { namespace_id: id },
      },
      readOnly: true,
      handler: (client, input) =>
        client.request("corekg", "/database/connections", {
          method: "GET",
          query: queryOf(input),
        }),
    },
    {
      name: "db_describe",
      description: "List tables or describe a table on an authorized database connection.",
      inputSchema: {
        type: "object",
        required: ["connection"],
        properties: {
          connection: id,
          table: { type: "string" },
          schema: { type: "string" },
          search: { type: "string" },
          offset: { type: "integer", minimum: 0 },
        },
      },
      readOnly: true,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", "/database/describe", {
          method: "POST",
          body: {
            connection: requiredString(body, "connection"),
            ...(typeof body.table === "string" ? { table: body.table } : {}),
            ...(typeof body.schema === "string" ? { schema: body.schema } : {}),
            ...(typeof body.search === "string" ? { search: body.search } : {}),
            ...(typeof body.offset === "number" ? { offset: body.offset } : {}),
          },
        });
      },
    },
    {
      name: "db_query",
      description: "Run one read-only SQL query on an authorized database connection.",
      inputSchema: {
        type: "object",
        required: ["connection", "sql"],
        properties: {
          connection: id,
          sql: { type: "string" },
          params: { type: "array", items: {} },
        },
      },
      readOnly: true,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", "/database/query", {
          method: "POST",
          body: {
            connection: requiredString(body, "connection"),
            sql: requiredString(body, "sql"),
            ...(Array.isArray(body.params) ? { params: body.params } : {}),
          },
        });
      },
    },
    {
      name: "db_execute",
      description: "Execute a write statement on an authorized database connection.",
      inputSchema: {
        type: "object",
        required: ["connection", "sql"],
        properties: {
          connection: id,
          sql: { type: "string" },
          params: { type: "array", items: {} },
        },
      },
      readOnly: false,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", "/database/execute", {
          method: "POST",
          body: {
            connection: requiredString(body, "connection"),
            sql: requiredString(body, "sql"),
            ...(Array.isArray(body.params) ? { params: body.params } : {}),
          },
        });
      },
    },
    {
      name: "db_request_access",
      description: "Request database access or a one-time read-only query.",
      inputSchema: {
        type: "object",
        required: ["namespace_id", "reason"],
        properties: {
          namespace_id: id,
          reason: { type: "string" },
          sql: { type: "string" },
          params: { type: "array", items: {} },
        },
      },
      readOnly: true,
      handler: (client, input) => {
        const body = objectOf(input);
        return client.request("corekg", "/database/access-requests", {
          method: "POST",
          body: {
            namespace_id: requiredString(body, "namespace_id"),
            reason: requiredString(body, "reason"),
            ...(typeof body.sql === "string" ? { sql: body.sql } : {}),
            ...(Array.isArray(body.params) ? { params: body.params } : {}),
          },
        });
      },
    },
    {
      name: "db_request_status",
      description: "Check a database access request or collect its one-time answer.",
      inputSchema: {
        type: "object",
        required: ["request"],
        properties: { request: id },
      },
      readOnly: true,
      handler: (client, input) =>
        client.request(
          "corekg",
          `/database/access-requests/${encodeURIComponent(requiredString(objectOf(input), "request"))}`,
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
