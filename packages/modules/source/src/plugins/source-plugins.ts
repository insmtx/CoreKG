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

export const sourceFileManifest: PluginManifest = {
  ...sourceManifest("file"),
  ui: { entry: "docs" },
};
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

const secretRef = z.string().regex(/^SOURCE_[A-Z0-9_]+$/);

function externalSourceManifest(
  type: Parameters<typeof sourcePluginKey>[0],
  configSchema: PluginManifest["configSchema"],
): PluginManifest {
  return {
    key: sourcePluginKey(type),
    version: "1.0.0",
    kinds: ["source"],
    configSchema,
    inputs: [],
    outputs: [],
    resourceTypes: ["source"],
    secretRefs: ["token_ref"],
    defaultEnabled: false,
  };
}

export const sourceConfluenceManifest: PluginManifest = externalSourceManifest(
  "confluence",
  z.strictObject({
    base_url: z.string().min(1),
    token_ref: secretRef,
    email: z.string().optional(),
    space_key: z.string().optional(),
    cql: z.string().optional(),
  }),
);

export const sourceGoogleDriveManifest: PluginManifest = externalSourceManifest(
  "google_drive",
  z.strictObject({
    base_url: z.string().optional(),
    token_ref: secretRef,
    folder_id: z.string().optional(),
    query: z.string().optional(),
    export_mime_type: z.enum(["text/plain", "text/markdown"]).optional(),
  }),
);

export const sourceGmailManifest: PluginManifest = externalSourceManifest(
  "gmail",
  z.strictObject({
    base_url: z.string().optional(),
    token_ref: secretRef,
    user_id: z.string().optional(),
    query: z.string().optional(),
  }),
);

export const sourceSlackManifest: PluginManifest = externalSourceManifest(
  "slack",
  z.strictObject({
    base_url: z.string().optional(),
    token_ref: secretRef,
    channel_ids: z.array(z.string().min(1)).optional(),
  }),
);

export const sourceManifests: readonly PluginManifest[] = [
  sourceFileManifest,
  sourceManualManifest,
  sourceWebManifest,
  sourceApiManifest,
  sourceBusinessRecordManifest,
  sourceDatabaseManifest,
  sourceConfluenceManifest,
  sourceGoogleDriveManifest,
  sourceGmailManifest,
  sourceSlackManifest,
];
