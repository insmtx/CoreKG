import { startServer, type ServerConfig } from "@corekg/framework";

export async function bootstrap(config: ServerConfig, modules: readonly string[]): Promise<void> {
  const server = await startServer(config);
  server.log.info({ modules }, "modules enabled");
}
