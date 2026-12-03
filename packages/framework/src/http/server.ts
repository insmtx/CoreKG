import Fastify, { type FastifyInstance } from "fastify";

export interface ServerConfig {
  service: string;
  host: string;
  port: number;
}

export function createServer(config: ServerConfig): FastifyInstance {
  const app = Fastify({ logger: true });
  app.get("/healthz", async () => ({ status: "ok", service: config.service }));
  return app;
}

export async function startServer(config: ServerConfig): Promise<FastifyInstance> {
  const app = createServer(config);
  await app.listen({ host: config.host, port: config.port });
  return app;
}
