import { z } from "zod";
import type { PluginManifest } from "@corekg/framework";
import { sourcePluginKey } from "../domain/source.js";

// Re-exported so the gating key helper lives alongside the source manifests;
// the authoritative definition stays in the domain (application imports it there).
export { sourcePluginKey };

const strictConfig = z.strictObject({});

function sourceManifest(type: Parameters<typeof sourcePluginKey>[0]): PluginManifest {
  return {
    key: sourcePluginKey(type),
    version: "1.0.0",
    kinds: ["source"],
    configSchema: strictConfig,
    inputs: [],
    outputs: [],
    resourceTypes: ["source"],
    defaultEnabled: true,
  };
}

export const sourceFileManifest: PluginManifest = sourceManifest("file");
export const sourceManualManifest: PluginManifest = sourceManifest("manual");
export const sourceWebManifest: PluginManifest = sourceManifest("web");
export const sourceApiManifest: PluginManifest = sourceManifest("api");
export const sourceBusinessRecordManifest: PluginManifest = sourceManifest("business_record");

/** Database sources double as a capability so Task 11 can add connections additively. */
export const sourceDatabaseManifest: PluginManifest = {
  ...sourceManifest("database"),
  kinds: ["source", "capability"],
  resourceTypes: ["source", "db_connection"],
  ui: { entry: "database" },
  secretRefs: ["dsn_ref"],
};

export const sourceManifests: readonly PluginManifest[] = [
  sourceFileManifest,
  sourceManualManifest,
  sourceWebManifest,
  sourceApiManifest,
  sourceBusinessRecordManifest,
  sourceDatabaseManifest,
];
