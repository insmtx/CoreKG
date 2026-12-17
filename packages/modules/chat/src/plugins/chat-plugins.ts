import { z } from "zod";
import type { PluginManifest } from "@corekg/framework";

const strictConfig = z.strictObject({});

function chatCapabilityManifest(key: string): PluginManifest {
  return {
    key,
    version: "1.0.0",
    kinds: ["capability"],
    configSchema: strictConfig,
    inputs: [],
    outputs: [],
    resourceTypes: ["chat_mode"],
    // Existing agent modes stay enabled for every namespace unless an admin disables them.
    defaultEnabled: true,
  };
}

/**
 * Agent chat modes beyond the baseline forest/direct modes. Capability is per
 * namespace: disabling one rejects the matching mode with 409 plugin_disabled.
 */
export const chatForestAgentManifest = chatCapabilityManifest("chat.forest_agent");
export const chatAgentManifest = chatCapabilityManifest("chat.agent");

export const chatManifests: readonly PluginManifest[] = [
  chatForestAgentManifest,
  chatAgentManifest,
];
