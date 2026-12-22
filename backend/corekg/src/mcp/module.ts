import { AppError, type Db, type ModuleDefinition } from "@corekg/framework";
import type { FastifyReply, FastifyRequest } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpClient, type McpBaseURLs } from "./client.js";
import { createKbMcpServer, createMcpServer } from "./server.js";

/** Structural copy of the tenancy authenticator; the backend injects it. */
export interface McpAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
}

export interface McpModuleDeps {
  authenticator: McpAuthenticator | ((db: Db) => McpAuthenticator);
  env?: NodeJS.ProcessEnv;
  /** Injectable for tests; production uses the global fetch. */
  fetch?: typeof fetch;
}

export function createMcpModule(deps: McpModuleDeps): ModuleDefinition {
  return {
    name: "mcp",
    register(app, context) {
      if (typeof deps.authenticator === "function" && context.db === undefined) {
        context.logger.warn("mcp module skipped: DATABASE_URL is not set");
        return;
      }
      const authenticator =
        typeof deps.authenticator === "function"
          ? deps.authenticator(context.db as Db)
          : deps.authenticator;
      const env = deps.env ?? process.env;
      const baseURLs: McpBaseURLs = {
        corekg:
          env.COREKG_BASE_URL?.trim() || `http://127.0.0.1:${context.config.port}`,
        insgraph: env.INSGRAPH_BASE_URL?.trim() || "http://127.0.0.1:8081",
      };

      const handlerWith = (
        serverFor: (client: ReturnType<typeof createMcpClient>) => ReturnType<typeof createMcpServer>,
      ) => async (
        request: FastifyRequest,
        reply: FastifyReply,
      ): Promise<void> => {
        await authenticator.authenticate(request);
        const header = request.headers.authorization;
        const apiKey =
          typeof header === "string" && header.startsWith("Bearer ")
            ? header.slice("Bearer ".length).trim()
            : "";
        if (apiKey === "") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }

        const client = createMcpClient({
          apiKey,
          baseURLs,
          ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
        });
        const server = serverFor(client);
        const transport = new StreamableHTTPServerTransport({
          enableJsonResponse: true,
        });

        reply.hijack();
        let closed = false;
        const close = (): void => {
          if (closed) return;
          closed = true;
          void transport.close().catch(() => undefined);
          void server.close().catch(() => undefined);
        };
        reply.raw.on("close", close);

        try {
          await server.connect(transport);
          await transport.handleRequest(request.raw, reply.raw, request.body);
        } catch (error) {
          request.log.error({ err: error }, "mcp request failed");
          if (!reply.raw.headersSent) {
            reply.raw.writeHead(500, { "content-type": "application/json" });
          }
          reply.raw.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: { code: -32603, message: "internal error" },
            }),
          );
          close();
        }
      };

      const handler = handlerWith((client) => createMcpServer(client));
      const kbHandler = handlerWith((client) => createKbMcpServer(client));
      app.post("/v3/mcp", handler);
      app.post("/v3/keapi/mcp", handler);
      app.post("/api/mcp", kbHandler);
    },
  };
}
