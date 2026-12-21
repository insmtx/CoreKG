import { z } from "zod";
import {
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_ITEMS,
  IMPORT_MAX_TEXT_CHARS,
  type PluginManifest,
} from "@corekg/framework";

/**
 * The graph capability mounted on existing Namespaces; disabling it only
 * blocks writes, already stored graph data stays readable.
 */
export const semanticGraphManifest: PluginManifest = {
  key: "semantic.graph",
  version: "1.0.0",
  kinds: ["capability"],
  configSchema: z.strictObject({}),
  inputs: [],
  outputs: [],
  resourceTypes: [
    "graph",
    "entity",
    "relation",
    "fact",
    "event",
    "ontology",
    "candidate",
    "review",
  ],
  ui: { entry: "graph" },
  defaultEnabled: true,
  import: {
    formats: ["txt", "csv", "xlsx"],
    maxFileBytes: IMPORT_MAX_FILE_BYTES,
    maxTextChars: IMPORT_MAX_TEXT_CHARS,
    maxItems: IMPORT_MAX_ITEMS,
    targets: [
      {
        key: "graph",
        previewPath: "/v3/graphs/:id/import/preview",
        bulkPath: "/v3/graphs/:id/import/bulk",
      },
    ],
  },
};
