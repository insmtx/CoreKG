import { z } from "zod";
import {
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_ITEMS,
  IMPORT_MAX_TEXT_CHARS,
  type PluginManifest,
  type PluginUiEntry,
} from "@corekg/framework";

const strictConfig = z.strictObject({});

function singleTargetImport(
  key: string,
  previewPath: string,
  bulkPath: string,
): NonNullable<PluginManifest["import"]> {
  return {
    formats: ["txt", "csv", "xlsx"],
    maxFileBytes: IMPORT_MAX_FILE_BYTES,
    maxTextChars: IMPORT_MAX_TEXT_CHARS,
    maxItems: IMPORT_MAX_ITEMS,
    targets: [{ key, previewPath, bulkPath }],
  };
}

function capabilityManifest(
  key: string,
  resourceTypes: string[],
  entry: PluginUiEntry,
  importCapability?: PluginManifest["import"],
): PluginManifest {
  return {
    key,
    version: "1.0.0",
    kinds: ["capability"],
    configSchema: strictConfig,
    inputs: [],
    outputs: [],
    resourceTypes,
    ui: { entry },
    defaultEnabled: true,
    ...(importCapability === undefined ? {} : { import: importCapability }),
  };
}

export const documentTagsManifest: PluginManifest = capabilityManifest(
  "document.tags",
  ["tag_group", "tag"],
  "tags",
  singleTargetImport("tags", "/v3/tags/import/preview", "/v3/tags/bulk"),
);
export const documentExcelManifest: PluginManifest = capabilityManifest(
  "document.excel",
  ["excel_sheet"],
  "excel",
);
export const documentQaManifest: PluginManifest = capabilityManifest(
  "document.qa",
  ["qa_pair"],
  "qa",
  singleTargetImport("qa", "/v3/qa-pairs/import/preview", "/v3/qa-pairs/bulk"),
);

export const documentManifests: readonly PluginManifest[] = [
  documentTagsManifest,
  documentExcelManifest,
  documentQaManifest,
];
