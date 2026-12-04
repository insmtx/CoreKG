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
 * Tool inputs are the HTTP contract types above, field for field. An MCP
 * server registers these; nothing here opens a database connection.
 * `get_evidence` joins once corekg exposes its public evidence route.
 */
export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (client: CoreKgClient, input: unknown) => Promise<unknown>;
}

const spaceIds = {
  type: "array",
  items: { type: "string" },
  minItems: 1,
  maxItems: 50,
};

export function createMcpTools(): McpToolDefinition[] {
  return [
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
      handler: (client, input) => listFacts(client, input as FactListQuery),
    },
  ];
}
