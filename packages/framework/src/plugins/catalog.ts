import type { PluginManifest } from "./types.js";
import { validatePluginManifest } from "./validate.js";

export interface PluginCatalog {
  register(manifest: PluginManifest): void;
  get(keyAtVersion: string): PluginManifest | undefined;
  getByKey(key: string): PluginManifest | undefined;
  list(): readonly PluginManifest[];
}

class InMemoryPluginCatalog implements PluginCatalog {
  private readonly byKeyAtVersion = new Map<string, PluginManifest>();
  private readonly byKey = new Map<string, PluginManifest>();

  register(manifest: PluginManifest): void {
    validatePluginManifest(manifest);
    const keyAtVersion = `${manifest.key}@${manifest.version}`;
    if (this.byKeyAtVersion.has(keyAtVersion)) {
      throw new Error(`duplicate plugin ${keyAtVersion}`);
    }
    if (this.byKey.has(manifest.key)) {
      throw new Error(`duplicate plugin key: ${manifest.key}`);
    }
    this.byKeyAtVersion.set(keyAtVersion, manifest);
    this.byKey.set(manifest.key, manifest);
  }

  get(keyAtVersion: string): PluginManifest | undefined {
    return this.byKeyAtVersion.get(keyAtVersion);
  }

  getByKey(key: string): PluginManifest | undefined {
    return this.byKey.get(key);
  }

  list(): readonly PluginManifest[] {
    return [...this.byKeyAtVersion.values()];
  }
}

export function createPluginCatalog(
  manifests: readonly PluginManifest[] = [],
): PluginCatalog {
  const catalog = new InMemoryPluginCatalog();
  for (const manifest of manifests) {
    catalog.register(manifest);
  }
  return catalog;
}
