import { z } from "zod";
import type { PluginManifest } from "@corekg/framework";

const strictConfig = z.strictObject({});

export const retrievalLexiconManifest: PluginManifest = {
  key: "retrieval.lexicon",
  version: "1.0.0",
  kinds: ["capability"],
  configSchema: strictConfig,
  inputs: [],
  outputs: [],
  resourceTypes: ["lexicon_entry"],
  ui: { entry: "lexicon" },
  defaultEnabled: true,
};
