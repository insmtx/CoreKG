import { loadServerConfig, type ServerConfig } from "@corekg/framework";

export function loadConfig(): ServerConfig {
  return loadServerConfig("insgraph");
}
