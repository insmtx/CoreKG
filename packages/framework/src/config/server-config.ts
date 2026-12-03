import { z } from "zod";
import type { ServerConfig } from "../http/server.js";

const schema = z.object({
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
});

export function loadServerConfig(service: string, env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = schema.parse(env);
  return { service, host: parsed.HOST, port: parsed.PORT };
}
