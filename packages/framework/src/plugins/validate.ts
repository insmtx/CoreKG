import { IMPORT_MAX_FILE_BYTES, IMPORT_MAX_ITEMS, IMPORT_MAX_TEXT_CHARS } from "../import/limits.js";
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
  "retriever",
]);

const UI_ENTRIES = new Set([
  "database",
  "workflows",
  "tags",
  "lexicon",
  "excel",
  "qa",
  "graph",
  "docs",
]);

const CONTENT_KINDS = new Set(["text", "excel"]);
const IMPORT_FORMATS = new Set(["txt", "csv", "xlsx"]);

const SUPPORTS_REQUIRED = new Set(["parser", "transform", "index", "publisher"]);
const RESOURCE_TYPES_REQUIRED = new Set(["source", "capability"]);

function manifestError(manifest: PluginManifest, reason: string): Error {
  return new Error(`invalid plugin manifest ${manifest.key}@${manifest.version}: ${reason}`);
}

function validateArtifactContracts(
  manifest: PluginManifest,
  field: "inputs" | "outputs",
): void {
  const contracts: unknown = manifest[field];
  if (!Array.isArray(contracts)) {
    throw manifestError(manifest, `${field} must be a list of artifact contracts`);
  }
  const keys = new Set<string>();
  for (const raw of contracts) {
    if (typeof raw !== "object" || raw === null) {
      throw manifestError(manifest, `${field} artifact contract must be an object`);
    }
    const contract = raw as Record<string, unknown>;
    if (typeof contract.key !== "string" || contract.key === "") {
      throw manifestError(manifest, `${field} artifact contract key must not be empty`);
    }
    if (typeof contract.type !== "string" || contract.type === "") {
      throw manifestError(manifest, `${field} artifact contract type must not be empty`);
    }
    if (typeof contract.schemaVersion !== "string" || contract.schemaVersion === "") {
      throw manifestError(manifest, `${field} artifact contract schemaVersion must not be empty`);
    }
    if (typeof contract.required !== "boolean") {
      throw manifestError(manifest, `${field} artifact contract required must be a boolean`);
    }
    if (contract.cardinality !== "one" && contract.cardinality !== "many") {
      throw manifestError(manifest, `${field} artifact contract cardinality must be one or many`);
    }
    if (field === "outputs") {
      if (keys.has(contract.key)) {
        throw manifestError(manifest, `duplicate output artifact contract key: ${contract.key}`);
      }
      keys.add(contract.key);
    }
  }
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
  if (manifest.stage !== undefined && typeof manifest.stage !== "boolean") {
    throw manifestError(manifest, "stage must be a boolean");
  }
  validateArtifactContracts(manifest, "inputs");
  validateArtifactContracts(manifest, "outputs");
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
  if (manifest.import !== undefined) {
    const capability = manifest.import;
    if (
      !Array.isArray(capability.formats) ||
      capability.formats.length === 0 ||
      capability.formats.some((format) => !IMPORT_FORMATS.has(format))
    ) {
      throw manifestError(manifest, "import.formats must be a non-empty list of txt/csv/xlsx");
    }
    const limits: Array<[string, number, number]> = [
      ["maxFileBytes", capability.maxFileBytes, IMPORT_MAX_FILE_BYTES],
      ["maxTextChars", capability.maxTextChars, IMPORT_MAX_TEXT_CHARS],
      ["maxItems", capability.maxItems, IMPORT_MAX_ITEMS],
    ];
    for (const [name, value, platformMax] of limits) {
      if (!Number.isInteger(value) || value <= 0) {
        throw manifestError(manifest, `import.${name} must be a positive integer`);
      }
      if (value > platformMax) {
        throw manifestError(manifest, `import.${name} must not exceed platform limit ${platformMax}`);
      }
    }
    if (!Array.isArray(capability.targets) || capability.targets.length === 0) {
      throw manifestError(manifest, "import.targets must be a non-empty list");
    }
    const targetKeys = new Set<string>();
    for (const target of capability.targets) {
      if (typeof target.key !== "string" || target.key === "") {
        throw manifestError(manifest, "import target key must not be empty");
      }
      if (targetKeys.has(target.key)) {
        throw manifestError(manifest, `import target key must be unique: ${target.key}`);
      }
      targetKeys.add(target.key);
      if (
        typeof target.previewPath !== "string" ||
        !target.previewPath.startsWith("/v3/") ||
        typeof target.bulkPath !== "string" ||
        !target.bulkPath.startsWith("/v3/")
      ) {
        throw manifestError(
          manifest,
          `import target paths must start with /v3/: ${target.key}`,
        );
      }
    }
  }
  const probe = manifest.configSchema.safeParse({ __corekg_unknown_probe__: true });
  if (probe.success) {
    throw manifestError(manifest, "configSchema must be a strict object rejecting unknown keys");
  }
}
