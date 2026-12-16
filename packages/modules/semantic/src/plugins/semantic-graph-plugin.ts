import { z } from "zod";
import type { PluginManifest } from "@corekg/framework";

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
};
