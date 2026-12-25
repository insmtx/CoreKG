import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ARTIFACTS } from "@corekg/contracts";
import { createPluginCatalog, type PluginManifest } from "@corekg/framework";
import { validateProfileStages, type StageSpec } from "../src/domain/profile.js";

const parserRouter: PluginManifest = {
  key: "parser-router",
  version: "1.0.0",
  kinds: ["parser"],
  configSchema: z.strictObject({ chain: z.array(z.string().min(1)).min(1) }),
  inputs: [ARTIFACTS.documentVersion],
  outputs: [ARTIFACTS.ir],
  supports: ["text", "excel"],
  stage: true,
};

const passageIndex: PluginManifest = {
  key: "passage.index",
  version: "1.0.0",
  kinds: ["index"],
  configSchema: z.strictObject({ chunkerVersion: z.string().min(1).optional() }),
  inputs: [ARTIFACTS.ir],
  outputs: [ARTIFACTS.passages],
  supports: ["text"],
  stage: true,
};

const passagePublish: PluginManifest = {
  key: "passage.publish",
  version: "1.0.0",
  kinds: ["publisher"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.documentVersion, ARTIFACTS.passages],
  outputs: [ARTIFACTS.publishedVersion],
  supports: ["text"],
  stage: true,
};

const excelPublish: PluginManifest = {
  key: "excel.publish",
  version: "1.0.0",
  kinds: ["publisher"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.documentVersion, ARTIFACTS.ir],
  outputs: [ARTIFACTS.publishedVersion],
  supports: ["excel"],
  stage: true,
};

const parserPlaintext: PluginManifest = {
  key: "parser.plaintext",
  version: "1.0.0",
  kinds: ["parser"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.documentVersion],
  outputs: [ARTIFACTS.ir],
  supports: ["text"],
};

const noopIndex: PluginManifest = {
  key: "custom.noop.index",
  version: "1.0.0",
  kinds: ["index"],
  configSchema: z.strictObject({}),
  inputs: [],
  outputs: [],
  supports: ["text", "excel"],
  stage: true,
};

const preIndex: PluginManifest = {
  key: "custom.pre.index",
  version: "1.0.0",
  kinds: ["index"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.documentVersion],
  outputs: [ARTIFACTS.ir],
  supports: ["text"],
  stage: true,
};

const parserAfterIndex: PluginManifest = {
  key: "custom.parser.one",
  version: "1.0.0",
  kinds: ["parser"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.ir],
  outputs: [
    {
      key: "ir_v2",
      type: "corekg.document.ir",
      schemaVersion: "1.0",
      required: true,
      cardinality: "one",
    },
  ],
  supports: ["text"],
  stage: true,
};

const secondParser: PluginManifest = {
  key: "custom.parser.two",
  version: "1.0.0",
  kinds: ["parser"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.ir],
  outputs: [
    {
      key: "ir_v3",
      type: "corekg.document.ir",
      schemaVersion: "1.0",
      required: true,
      cardinality: "one",
    },
  ],
  supports: ["text"],
  stage: true,
};

const secondIndex: PluginManifest = {
  key: "custom.second.index",
  version: "1.0.0",
  kinds: ["index"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.ir],
  outputs: [
    {
      key: "passages_extra",
      type: "corekg.passages",
      schemaVersion: "1.0",
      required: true,
      cardinality: "one",
    },
  ],
  supports: ["text"],
  stage: true,
};

const duplicateParser: PluginManifest = {
  key: "custom.duplicate.parser",
  version: "1.0.0",
  kinds: ["parser"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.documentVersion],
  outputs: [ARTIFACTS.ir],
  supports: ["text"],
  stage: true,
};

const optionalIndex: PluginManifest = {
  key: "custom.optional.index",
  version: "1.0.0",
  kinds: ["index"],
  configSchema: z.strictObject({}),
  inputs: [{ ...ARTIFACTS.ir, required: false }],
  outputs: [],
  supports: ["text"],
  stage: true,
};

const sourceStage: PluginManifest = {
  key: "custom.source",
  version: "1.0.0",
  kinds: ["source"],
  configSchema: z.strictObject({}),
  inputs: [],
  outputs: [],
  supports: ["text"],
  resourceTypes: ["document"],
  stage: true,
};

const badTypeInput: PluginManifest = {
  key: "custom.bad.type",
  version: "1.0.0",
  kinds: ["index"],
  configSchema: z.strictObject({}),
  inputs: [
    {
      key: "document_version",
      type: "corekg.other",
      schemaVersion: "1.0",
      required: true,
      cardinality: "one",
    },
  ],
  outputs: [],
  supports: ["text"],
  stage: true,
};

const badVersionInput: PluginManifest = {
  key: "custom.bad.version",
  version: "1.0.0",
  kinds: ["index"],
  configSchema: z.strictObject({}),
  inputs: [
    {
      key: "document_version",
      type: "corekg.document.version",
      schemaVersion: "2.0",
      required: true,
      cardinality: "one",
    },
  ],
  outputs: [],
  supports: ["text"],
  stage: true,
};

const badCardinalityInput: PluginManifest = {
  key: "custom.bad.cardinality",
  version: "1.0.0",
  kinds: ["index"],
  configSchema: z.strictObject({}),
  inputs: [{ ...ARTIFACTS.documentVersion, cardinality: "many" }],
  outputs: [],
  supports: ["text"],
  stage: true,
};

const badOptionalInput: PluginManifest = {
  key: "custom.bad.optional",
  version: "1.0.0",
  kinds: ["index"],
  configSchema: z.strictObject({}),
  inputs: [
    {
      key: "document_version",
      type: "corekg.other",
      schemaVersion: "1.0",
      required: false,
      cardinality: "one",
    },
  ],
  outputs: [],
  supports: ["text"],
  stage: true,
};

function catalog() {
  return createPluginCatalog([
    parserRouter,
    passageIndex,
    passagePublish,
    excelPublish,
    parserPlaintext,
    noopIndex,
    preIndex,
    parserAfterIndex,
    secondParser,
    secondIndex,
    duplicateParser,
    optionalIndex,
    sourceStage,
    badTypeInput,
    badVersionInput,
    badCardinalityInput,
    badOptionalInput,
  ]);
}

const stage = (
  kind: StageSpec["kind"],
  plugin: string,
  config: Record<string, unknown> = {},
): StageSpec => ({ kind, plugin, config });

const validate = (
  purpose: "document_ingestion" | "document_parsing" | "custom",
  contentKind: "text" | "excel",
  stages: StageSpec[],
) => validateProfileStages({ purpose, contentKind, stages }, catalog());

const textChain = () => [
  stage("parser", "parser-router@1.0.0", { chain: ["plaintext"] }),
  stage("index", "passage.index@1.0.0", { chunkerVersion: "v2" }),
  stage("publisher", "passage.publish@1.0.0"),
];

const excelChain = () => [
  stage("parser", "parser-router@1.0.0", { chain: ["excel"] }),
  stage("publisher", "excel.publish@1.0.0"),
];

describe("validateProfileStages", () => {
  it("accepts parser -> index -> publish for text ingestion", () => {
    expect(() => validate("document_ingestion", "text", textChain())).not.toThrow();
  });

  it("accepts parser -> excel.publish for excel ingestion", () => {
    expect(() => validate("document_ingestion", "excel", excelChain())).not.toThrow();
  });

  it("accepts parser-only for document_parsing", () => {
    expect(() =>
      validate("document_parsing", "text", [
        stage("parser", "parser-router@1.0.0", { chain: ["plaintext"] }),
      ]),
    ).not.toThrow();
  });

  it("accepts a single input-free index stage for custom", () => {
    expect(() =>
      validate("custom", "text", [stage("index", "custom.noop.index@1.0.0")]),
    ).not.toThrow();
  });

  it("allows free composition without parser-first/unique or index-count limits", () => {
    expect(() =>
      validate("custom", "text", [
        stage("index", "custom.pre.index@1.0.0"),
        stage("parser", "custom.parser.one@1.0.0"),
        stage("parser", "custom.parser.two@1.0.0"),
        stage("index", "passage.index@1.0.0", { chunkerVersion: "v2" }),
        stage("index", "custom.second.index@1.0.0"),
        stage("publisher", "passage.publish@1.0.0"),
      ]),
    ).not.toThrow();
  });

  it("allows optional inputs to be absent or present", () => {
    expect(() =>
      validate("custom", "text", [stage("index", "custom.optional.index@1.0.0")]),
    ).not.toThrow();
    expect(() =>
      validate("custom", "text", [
        stage("parser", "parser-router@1.0.0", { chain: ["plaintext"] }),
        stage("index", "custom.optional.index@1.0.0"),
      ]),
    ).not.toThrow();
  });

  it("rejects empty stages", () => {
    expect(() => validate("custom", "text", [])).toThrow(/profile_invalid:.*stages/);
  });

  it("rejects unknown plugins and plugins without name@version", () => {
    expect(() =>
      validate("custom", "text", [stage("index", "missing@1.0.0")]),
    ).toThrow(/profile_invalid:.*unknown plugin/);
    expect(() =>
      validate("custom", "text", [stage("index", "custom.noop.index")]),
    ).toThrow(/profile_invalid:.*name@version/);
  });

  it("rejects manifests without stage:true, including parser.* plugins", () => {
    expect(() =>
      validate("document_parsing", "text", [stage("parser", "parser.plaintext@1.0.0")]),
    ).toThrow(/profile_invalid:.*stage/);
  });

  it("rejects kind mismatches and non-stage kinds such as source", () => {
    expect(() =>
      validate("custom", "text", [stage("index", "parser-router@1.0.0")]),
    ).toThrow(/profile_invalid:.*kind mismatch/);
    expect(() =>
      validate("custom", "text", [stage("source", "custom.source@1.0.0")]),
    ).toThrow(/profile_invalid:.*stage kind source/);
  });

  it("rejects supports mismatches", () => {
    expect(() =>
      validate("custom", "excel", [stage("index", "passage.index@1.0.0")]),
    ).toThrow(/profile_invalid:.*supports/);
  });

  it("rejects invalid plugin config", () => {
    expect(() =>
      validate("custom", "text", [stage("parser", "parser-router@1.0.0", { chain: [] })]),
    ).toThrow(/profile_invalid:.*invalid config/);
  });

  it("rejects missing required inputs", () => {
    expect(() =>
      validate("custom", "text", [stage("index", "passage.index@1.0.0")]),
    ).toThrow(/profile_invalid:.*missing required input ir/);
  });

  it("rejects input type, schemaVersion and cardinality mismatches", () => {
    expect(() =>
      validate("custom", "text", [stage("index", "custom.bad.type@1.0.0")]),
    ).toThrow(/profile_invalid:.*type mismatch/);
    expect(() =>
      validate("custom", "text", [stage("index", "custom.bad.version@1.0.0")]),
    ).toThrow(/profile_invalid:.*schemaVersion mismatch/);
    expect(() =>
      validate("custom", "text", [stage("index", "custom.bad.cardinality@1.0.0")]),
    ).toThrow(/profile_invalid:.*cardinality mismatch/);
    expect(() =>
      validate("custom", "text", [stage("index", "custom.bad.optional@1.0.0")]),
    ).toThrow(/profile_invalid:.*type mismatch/);
  });

  it("rejects duplicate output artifact keys", () => {
    expect(() =>
      validate("custom", "text", [
        stage("parser", "parser-router@1.0.0", { chain: ["plaintext"] }),
        stage("parser", "custom.duplicate.parser@1.0.0"),
      ]),
    ).toThrow(/profile_invalid:.*duplicate output artifact ir/);
  });

  it("requires published_version for document_ingestion", () => {
    expect(() =>
      validate("document_ingestion", "text", [
        stage("parser", "parser-router@1.0.0", { chain: ["plaintext"] }),
        stage("index", "passage.index@1.0.0", { chunkerVersion: "v2" }),
      ]),
    ).toThrow(/profile_invalid:.*requires artifact published_version/);
  });

  it("requires ir for document_parsing", () => {
    expect(() =>
      validate("document_parsing", "text", [stage("index", "custom.noop.index@1.0.0")]),
    ).toThrow(/profile_invalid:.*requires artifact ir/);
  });
});
