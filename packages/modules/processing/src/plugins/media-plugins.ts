import { z } from "zod";
import type { PluginManifest } from "@corekg/framework";

const strictConfig = z.strictObject({});

/** Describes figure/chart blocks and standalone images via the multimodal model. */
export const multimodalTransformManifest: PluginManifest = {
  key: "transform.multimodal",
  version: "1.0.0",
  kinds: ["transform"],
  configSchema: strictConfig,
  inputs: ["document_ir"],
  outputs: ["document_ir"],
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
  inputs: ["document_ir"],
  outputs: ["document_ir"],
  supports: ["text"],
  secretRefs: ["ASR_API_KEY"],
  defaultEnabled: true,
};

export const mediaTransformManifests: readonly PluginManifest[] = [
  multimodalTransformManifest,
  asrTransformManifest,
];
