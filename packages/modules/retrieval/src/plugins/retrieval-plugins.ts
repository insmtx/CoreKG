import { z } from "zod";
import {
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_ITEMS,
  IMPORT_MAX_TEXT_CHARS,
  type PluginManifest,
} from "@corekg/framework";

const strictConfig = z.strictObject({});

/** Optional Elasticsearch keyword retriever; opt-in per namespace, PG stays fallback. */
export const elasticsearchRetrieverManifest: PluginManifest = {
  key: "retriever.es",
  version: "1.0.0",
  kinds: ["retriever"],
  configSchema: strictConfig,
  inputs: [],
  outputs: [],
  resourceTypes: ["chunk"],
  defaultEnabled: false,
};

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
  import: {
    formats: ["txt", "csv", "xlsx"],
    maxFileBytes: IMPORT_MAX_FILE_BYTES,
    maxTextChars: IMPORT_MAX_TEXT_CHARS,
    maxItems: IMPORT_MAX_ITEMS,
    targets: [
      {
        key: "synonyms",
        previewPath: "/v3/lexicon/synonyms/import/preview",
        bulkPath: "/v3/lexicon/synonyms/bulk",
      },
      {
        key: "terms",
        previewPath: "/v3/lexicon/terms/import/preview",
        bulkPath: "/v3/lexicon/terms/bulk",
      },
    ],
  },
};
