import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { createKbMcpTools, createMcpTools, type CoreKgClient } from "@corekg/sdk";

/** A fresh protocol server per request; no session state is kept between calls. */
export function createMcpServer(client: CoreKgClient): Server {
  const server = new Server(
    { name: "corekg-mcp-server", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  const tools = createMcpTools();

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as Tool["inputSchema"],
      annotations: { readOnlyHint: tool.readOnly },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((entry) => entry.name === request.params.name);
    if (tool === undefined) {
      throw new McpError(ErrorCode.MethodNotFound, `unknown tool: ${request.params.name}`);
    }
    try {
      const result = await tool.handler(client, request.params.arguments ?? {});
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      return {
        content: [{ type: "text", text: messageOf(error) }],
        isError: true,
      };
    }
  });

  return server;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? `${code}: ${error.message}` : error.message;
  }
  return String(error);
}

/** Minimal public knowledge MCP surface: only the five kb_* tools. */
export function createKbMcpServer(client: CoreKgClient): Server {
  const server = new Server(
    { name: "corekg-kb-mcp-server", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  const tools = createKbMcpTools();

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as Tool["inputSchema"],
      annotations: { readOnlyHint: tool.readOnly },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((entry) => entry.name === request.params.name);
    if (tool === undefined) {
      throw new McpError(ErrorCode.MethodNotFound, `unknown tool: ${request.params.name}`);
    }
    try {
      const result = await tool.handler(client, request.params.arguments ?? {});
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      return {
        content: [{ type: "text", text: messageOf(error) }],
        isError: true,
      };
    }
  });
  return server;
}
