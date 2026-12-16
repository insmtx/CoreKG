import { z } from "zod";
import type { PluginManifest } from "@corekg/framework";

/** Capability manifest for the per-namespace processing workflow; gating key for profile/run writes. */
export const processingWorkflowManifest: PluginManifest = {
  key: "processing.workflow",
  version: "1.0.0",
  kinds: ["capability"],
  configSchema: z.strictObject({}),
  inputs: [],
  outputs: [],
  resourceTypes: ["processing_profile"],
  ui: { entry: "workflows" },
  defaultEnabled: true,
};
