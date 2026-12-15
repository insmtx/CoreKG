import type { PluginHandler, PluginManifest } from "./types.js";

export interface RegisteredPlugin {
  manifest: PluginManifest;
  handler: PluginHandler;
}

export interface PluginRegistry {
  register(manifest: PluginManifest, handler: PluginHandler): void;
  get(nameAtVersion: string): RegisteredPlugin | undefined;
  list(): readonly PluginManifest[];
}

export class InMemoryPluginRegistry implements PluginRegistry {
  private readonly plugins = new Map<string, RegisteredPlugin>();

  register(manifest: PluginManifest, handler: PluginHandler): void {
    const key = `${manifest.name}@${manifest.version}`;
    if (this.plugins.has(key)) {
      throw new Error(`duplicate plugin ${key}`);
    }
    this.plugins.set(key, { manifest, handler });
  }

  get(nameAtVersion: string): RegisteredPlugin | undefined {
    return this.plugins.get(nameAtVersion);
  }

  list(): readonly PluginManifest[] {
    return [...this.plugins.values()].map((plugin) => plugin.manifest);
  }
}

export function createPluginRegistry(): PluginRegistry {
  return new InMemoryPluginRegistry();
}
