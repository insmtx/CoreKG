import type { PluginHandler, PluginManifest, PluginRegistry } from "./types.js";

export class InMemoryPluginRegistry implements PluginRegistry {
  private readonly entries = new Map<
    string,
    { manifest: PluginManifest; handler: PluginHandler }
  >();

  register(manifest: PluginManifest, handler: PluginHandler): void {
    const key = `${manifest.name}@${manifest.version}`;
    if (this.entries.has(key)) {
      throw new Error(`duplicate plugin ${key}`);
    }
    this.entries.set(key, { manifest, handler });
  }

  get(nameAtVersion: string) {
    return this.entries.get(nameAtVersion);
  }

  list(): readonly PluginManifest[] {
    return [...this.entries.values()].map((entry) => entry.manifest);
  }
}

export function createPluginRegistry(): PluginRegistry {
  return new InMemoryPluginRegistry();
}
