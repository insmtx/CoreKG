import { startService, type ModuleDefinition, type ServerConfig } from "@corekg/framework";

export async function bootstrap(
  config: ServerConfig,
  modules: readonly ModuleDefinition[],
): Promise<void> {
  await startService({ config, modules });
}
