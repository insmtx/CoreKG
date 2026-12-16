import type { PluginHandler, PluginManifest } from "./types.js";
import { validatePluginManifest } from "./validate.js";

export interface RegisteredPlugin {
  manifest: PluginManifest;
  handler: PluginHandler;
}

export interface PluginRegistry {
  register(manifest: PluginManifest, handler: PluginHandler): void;
  get(keyAtVersion: string): RegisteredPlugin | undefined;
  list(): readonly PluginManifest[];
}

export class InMemoryPluginRegistry implements PluginRegistry {
  private readonly plugins = new Map<string, RegisteredPlugin>();

  register(manifest: PluginManifest, handler: PluginHandler): void {
    validatePluginManifest(manifest);
    const key = `${manifest.key}@${manifest.version}`;
    if (this.plugins.has(key)) {
      throw new Error(`duplicate plugin ${key}`);
    }
    this.plugins.set(key, { manifest, handler });
  }

  get(keyAtVersion: string): RegisteredPlugin | undefined {
    return this.plugins.get(keyAtVersion);
  }

  list(): readonly PluginManifest[] {
    return [...this.plugins.values()].map((plugin) => plugin.manifest);
  }
}

export function createPluginRegistry(): PluginRegistry {
  return new InMemoryPluginRegistry();
}
