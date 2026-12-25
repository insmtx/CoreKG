import { z } from "zod";
import type { PluginManifest } from "@corekg/framework";
import {
  WEB_FETCH_PLUGIN_KEY,
  WEB_SEARCH_PLUGIN_KEY,
} from "../domain/agent-tool-keys.js";

export { WEB_FETCH_PLUGIN_KEY, WEB_SEARCH_PLUGIN_KEY };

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
 * Chat modes are capability plugins per namespace: disabling one rejects the
 * matching mode with 409 plugin_disabled while existing history stays readable.
 */
export const chatQaManifest = chatCapabilityManifest("chat.qa");
export const chatForestAgentManifest = chatCapabilityManifest("chat.forest_agent");
export const chatAgentManifest = chatCapabilityManifest("chat.agent");

const webSearchConfig = z.strictObject({
  endpoint: z
    .string()
    .min(1)
    .optional()
    .describe("HTTP(S) endpoint of the configured search provider."),
  api_key_ref: z
    .string()
    .regex(/^SOURCE_[A-Z0-9_]+$/)
    .optional()
    .describe("SOURCE_* env ref holding the provider API key."),
  max_results: z.number().int().min(1).max(10).optional(),
  timeout_ms: z.number().int().min(1000).max(30_000).optional(),
});

const webFetchConfig = z.strictObject({
  timeout_ms: z.number().int().min(1000).max(30_000).optional(),
  max_bytes: z.number().int().min(1024).max(1_048_576).optional(),
  max_chars: z.number().int().min(100).max(50_000).optional(),
});

export const webSearchManifest: PluginManifest = {
  key: WEB_SEARCH_PLUGIN_KEY,
  version: "1.0.0",
  kinds: ["capability"],
  configSchema: webSearchConfig,
  inputs: [],
  outputs: [],
  resourceTypes: ["web_search_result"],
  secretRefs: ["api_key_ref"],
  defaultEnabled: false,
};

export const webFetchManifest: PluginManifest = {
  key: WEB_FETCH_PLUGIN_KEY,
  version: "1.0.0",
  kinds: ["capability"],
  configSchema: webFetchConfig,
  inputs: [],
  outputs: [],
  resourceTypes: ["web_page"],
  defaultEnabled: false,
};

export const chatManifests: readonly PluginManifest[] = [
  chatQaManifest,
  chatForestAgentManifest,
  chatAgentManifest,
  webSearchManifest,
  webFetchManifest,
];
