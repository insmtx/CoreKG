import { z } from "zod";
import type { ParserExecution, PluginManifest } from "@corekg/framework";

export const PARSERS = ["mineru", "plaintext", "excel", "docx", "pptx", "html"] as const;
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

function buildParserManifest(spec: ParserPluginSpec): PluginManifest {
  return {
    key: parserPluginKey(spec.name),
    version: "1.0.0",
    kinds: ["parser"],
    configSchema: strictConfig,
    inputs: ["document_version"],
    outputs: ["ir_uri"],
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
];

export const parserPluginManifests: readonly PluginManifest[] = SPECS.map(buildParserManifest);

export function parserPluginManifestOf(name: ParserName): PluginManifest | undefined {
  const key = parserPluginKey(name);
  return parserPluginManifests.find((manifest) => manifest.key === key);
}
