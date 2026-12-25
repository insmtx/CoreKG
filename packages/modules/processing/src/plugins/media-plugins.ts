import { z } from "zod";
import type { PluginManifest } from "@corekg/framework";

const strictConfig = z.strictObject({});
const documentIr = {
  key: "document_ir",
  type: "corekg.document.ir",
  schemaVersion: "1.0",
  required: true,
  cardinality: "one" as const,
};

/** Describes figure/chart blocks and standalone images via the multimodal model. */
export const multimodalTransformManifest: PluginManifest = {
  key: "transform.multimodal",
  version: "1.0.0",
  kinds: ["transform"],
  configSchema: strictConfig,
  inputs: [documentIr],
  outputs: [documentIr],
  supports: ["text"],
  secretRefs: ["MULTIMODAL_API_KEY", "MODEL_API_KEY"],
  defaultEnabled: true,
};

/** Transcribes audio/video sound tracks with an OpenAI-compatible ASR endpoint. */
export const asrTransformManifest: PluginManifest = {
  key: "transform.asr",
  version: "1.0.0",
  kinds: ["transform"],
  configSchema: strictConfig,
  inputs: [documentIr],
  outputs: [documentIr],
  supports: ["text"],
  secretRefs: ["ASR_API_KEY"],
  defaultEnabled: true,
};

export const mediaTransformManifests: readonly PluginManifest[] = [
  multimodalTransformManifest,
  asrTransformManifest,
];
