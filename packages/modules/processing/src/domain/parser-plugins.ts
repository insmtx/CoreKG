import { z } from "zod";
import type { ArtifactContract, ParserExecution, PluginManifest } from "@corekg/framework";

export const PARSERS = [
  "mineru",
  "plaintext",
  "excel",
  "docx",
  "pptx",
  "html",
  "image",
  "video",
  "audio",
  "doc",
  "ppt",
  "xls",
] as const;
export type ParserName = (typeof PARSERS)[number] | (string & {});
export type { ParserExecution };

export const PARSER_PLUGIN_PREFIX = "parser.";

export function parserPluginKey(name: ParserName): string {
  return `${PARSER_PLUGIN_PREFIX}${name}`;
}

export function parserNameOfPluginKey(key: string): string | undefined {
  if (!key.startsWith(PARSER_PLUGIN_PREFIX)) {
    return undefined;
  }
  const name = key.slice(PARSER_PLUGIN_PREFIX.length);
  return name === "" ? undefined : name;
}

interface ParserPluginSpec {
  name: ParserName;
  mimeTypes: string[];
  extensions: string[];
  execution: ParserExecution;
  supports: Array<"text" | "excel">;
}

const strictConfig = z.strictObject({});

// Mirrors ARTIFACTS.documentVersion / ARTIFACTS.ir; domain layers cannot import contracts.
const DOCUMENT_VERSION: ArtifactContract = {
  key: "document_version",
  type: "corekg.document.version",
  schemaVersion: "1.0",
  required: true,
  cardinality: "one",
};
const IR: ArtifactContract = {
  key: "ir",
  type: "corekg.document.ir",
  schemaVersion: "1.0",
  required: true,
  cardinality: "one",
};

function buildParserManifest(spec: ParserPluginSpec): PluginManifest {
  return {
    key: parserPluginKey(spec.name),
    version: "1.0.0",
    kinds: ["parser"],
    configSchema: strictConfig,
    inputs: [DOCUMENT_VERSION],
    outputs: [IR],
    supports: spec.supports,
    defaultEnabled: true,
    parser: {
      mimeTypes: spec.mimeTypes,
      extensions: spec.extensions,
      execution: spec.execution,
    },
  };
}

const SPECS: ParserPluginSpec[] = [
  {
    name: "mineru",
    mimeTypes: ["application/pdf"],
    extensions: ["pdf"],
    execution: "pipeline",
    supports: ["text"],
  },
  {
    name: "plaintext",
    mimeTypes: ["text/plain", "text/markdown"],
    extensions: ["txt", "md"],
    execution: "pipeline",
    supports: ["text"],
  },
  {
    name: "excel",
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/csv",
    ],
    extensions: ["xlsx", "csv"],
    execution: "excel",
    supports: ["excel"],
  },
  {
    name: "docx",
    mimeTypes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    extensions: ["docx"],
    execution: "document",
    supports: ["text"],
  },
  {
    name: "pptx",
    mimeTypes: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    extensions: ["pptx"],
    execution: "document",
    supports: ["text"],
  },
  {
    name: "html",
    mimeTypes: ["text/html", "application/xhtml+xml"],
    extensions: ["html", "htm"],
    execution: "document",
    supports: ["text"],
  },
  {
    name: "image",
    mimeTypes: [
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/bmp",
      "image/gif",
      "image/tiff",
    ],
    extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff"],
    execution: "pipeline",
    supports: ["text"],
  },
  {
    name: "video",
    mimeTypes: [
      "video/mp4",
      "video/quicktime",
      "video/webm",
      "video/x-matroska",
      "video/x-msvideo",
    ],
    extensions: ["mp4", "mov", "webm", "mkv", "avi"],
    execution: "pipeline",
    supports: ["text"],
  },
  {
    name: "audio",
    mimeTypes: [
      "audio/mpeg",
      "audio/wav",
      "audio/x-wav",
      "audio/mp4",
      "audio/m4a",
      "audio/x-m4a",
      "audio/ogg",
      "audio/flac",
      "audio/aac",
    ],
    extensions: ["mp3", "wav", "m4a", "ogg", "flac", "aac"],
    execution: "pipeline",
    supports: ["text"],
  },
  {
    name: "doc",
    mimeTypes: ["application/msword"],
    extensions: ["doc", "dot"],
    execution: "document",
    supports: ["text"],
  },
  {
    name: "ppt",
    mimeTypes: ["application/vnd.ms-powerpoint"],
    extensions: ["ppt", "pot"],
    execution: "document",
    supports: ["text"],
  },
  {
    name: "xls",
    mimeTypes: ["application/vnd.ms-excel"],
    extensions: ["xls", "xlt"],
    execution: "excel",
    supports: ["excel"],
  },
];

export const parserPluginManifests: readonly PluginManifest[] = SPECS.map(buildParserManifest);

export function parserPluginManifestOf(name: ParserName): PluginManifest | undefined {
  const key = parserPluginKey(name);
  return parserPluginManifests.find((manifest) => manifest.key === key);
}
