import type { PluginManifest, PluginUiEntry } from "./types.js";

const KEY_PATTERN = /^[a-z][a-z0-9._-]*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

const PLUGIN_KINDS = new Set([
  "source",
  "parser",
  "transform",
  "index",
  "publisher",
  "capability",
]);

const UI_ENTRIES = new Set([
  "database",
  "workflows",
  "tags",
  "lexicon",
  "excel",
  "qa",
  "graph",
]);

const CONTENT_KINDS = new Set(["text", "excel"]);

const SUPPORTS_REQUIRED = new Set(["parser", "transform", "index", "publisher"]);
const RESOURCE_TYPES_REQUIRED = new Set(["source", "capability"]);

function manifestError(manifest: PluginManifest, reason: string): Error {
  return new Error(`invalid plugin manifest ${manifest.key}@${manifest.version}: ${reason}`);
}

/** Rejects manifests that cannot be registered safely in a plugin catalog. */
export function validatePluginManifest(manifest: PluginManifest): void {
  if (!KEY_PATTERN.test(manifest.key)) {
    throw manifestError(manifest, "key must match /^[a-z][a-z0-9._-]*$/");
  }
  if (!VERSION_PATTERN.test(manifest.version)) {
    throw manifestError(manifest, "version must match /^\\d+\\.\\d+\\.\\d+$/");
  }
  if (
    !Array.isArray(manifest.kinds) ||
    manifest.kinds.length === 0 ||
    manifest.kinds.some((kind) => !PLUGIN_KINDS.has(kind))
  ) {
    throw manifestError(manifest, "kinds must be a non-empty list of valid plugin kinds");
  }
  if (manifest.kinds.some((kind) => SUPPORTS_REQUIRED.has(kind))) {
    if (
      !Array.isArray(manifest.supports) ||
      manifest.supports.length === 0 ||
      manifest.supports.some((support) => !CONTENT_KINDS.has(support))
    ) {
      throw manifestError(
        manifest,
        "supports must be a non-empty list for parser/transform/index/publisher kinds",
      );
    }
  }
  if (manifest.kinds.some((kind) => RESOURCE_TYPES_REQUIRED.has(kind))) {
    if (
      !Array.isArray(manifest.resourceTypes) ||
      manifest.resourceTypes.length === 0 ||
      manifest.resourceTypes.some((type) => typeof type !== "string" || type === "")
    ) {
      throw manifestError(
        manifest,
        "resourceTypes must be a non-empty list for source/capability kinds",
      );
    }
  }
  if (manifest.ui?.entry !== undefined && !UI_ENTRIES.has(manifest.ui.entry as PluginUiEntry)) {
    throw manifestError(manifest, "ui.entry must be a valid plugin UI entry");
  }
  if (manifest.parser !== undefined) {
    const { mimeTypes, extensions, execution } = manifest.parser;
    if (
      !Array.isArray(mimeTypes) ||
      mimeTypes.some((item) => typeof item !== "string" || item === "") ||
      !Array.isArray(extensions) ||
      extensions.some((item) => typeof item !== "string" || item === "") ||
      !["pipeline", "excel", "document"].includes(execution)
    ) {
      throw manifestError(manifest, "parser routing metadata is invalid");
    }
  }
  const probe = manifest.configSchema.safeParse({ __corekg_unknown_probe__: true });
  if (probe.success) {
    throw manifestError(manifest, "configSchema must be a strict object rejecting unknown keys");
  }
}
