import { z } from "zod";
import type { PluginManifest, PluginUiEntry } from "@corekg/framework";

const strictConfig = z.strictObject({});

function capabilityManifest(
  key: string,
  resourceTypes: string[],
  entry: PluginUiEntry,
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
  };
}

export const documentTagsManifest: PluginManifest = capabilityManifest(
  "document.tags",
  ["tag_group", "tag"],
  "tags",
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
);

export const documentManifests: readonly PluginManifest[] = [
  documentTagsManifest,
  documentExcelManifest,
  documentQaManifest,
];
