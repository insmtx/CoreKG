import { createServer } from "node:net";

const SCENES = [
  { scene: "qa", model: "MODEL_QA_MODEL", baseUrl: "MODEL_QA_BASE_URL", apiKey: "MODEL_QA_API_KEY" },
  { scene: "embedding", model: "MODEL_EMBEDDING_MODEL", baseUrl: "MODEL_EMBEDDING_BASE_URL", apiKey: "MODEL_EMBEDDING_API_KEY" },
  { scene: "rerank", model: "MODEL_RERANK_MODEL", baseUrl: "MODEL_RERANK_BASE_URL", apiKey: "MODEL_RERANK_API_KEY" },
  { scene: "extraction", model: "MODEL_EXTRACTION_MODEL", baseUrl: "MODEL_EXTRACTION_BASE_URL", apiKey: "MODEL_EXTRACTION_API_KEY" },
];

const EMBED_DIMENSIONS = 1024;

function text(env, key) {
  return (env[key] ?? "").trim();
}

function number(env, key, fallback) {
  const raw = text(env, key);
  return raw === "" ? fallback : Number(raw);
}

function url(value) {
  return value.replace(/\/+$/, "");
}

/** Builds the test config from environment variables. Secrets are never logged. */
export function loadConfig(env = process.env) {
  const defaultBase = url(text(env, "MODEL_BASE_URL"));
  const defaultKey = text(env, "MODEL_API_KEY");
  const scenes = {};
  for (const item of SCENES) {
    scenes[item.scene] = {
      scene: item.scene,
      model: text(env, item.model),
      baseUrl: url(text(env, item.baseUrl) || defaultBase),
      apiKey: text(env, item.apiKey) || defaultKey,
      dimensions: item.scene === "embedding" ? number(env, "MODEL_EMBEDDING_DIMENSIONS", EMBED_DIMENSIONS) : null,
    };
  }

  const judgeEnabled = text(env, "JUDGE_ENABLED") !== "false";
  const judgeModel = text(env, "JUDGE_MODEL");
  const judgeBase = url(text(env, "JUDGE_BASE_URL") || scenes.qa.baseUrl);
  const judgeKey = text(env, "JUDGE_API_KEY") || scenes.qa.apiKey;

  return {
    modelBaseUrl: defaultBase,
    modelApiKey: defaultKey,
    embedDimensions: EMBED_DIMENSIONS,
    scenes,
    judge: {
      enabled: judgeEnabled,
      model: judgeModel === "" ? scenes.qa.model : judgeModel,
      baseUrl: judgeBase,
      apiKey: judgeKey,
      reusedQa: judgeModel === "",
    },
    mineru: {
      endpoint: text(env, "MINERU_ENDPOINT"),
      parserVersion: text(env, "MINERU_PARSER_VERSION") || "mineru",
      enabled: text(env, "MINERU_ENDPOINT") !== "",
    },
    effect: {
      enabled: text(env, "EFFECT_ENABLED") !== "false",
      thresholds: {
        retrievalRecall: number(env, "EFFECT_RETRIEVAL_RECALL_MIN", 0.75),
        retrievalMrr: number(env, "EFFECT_RETRIEVAL_MRR_MIN", 0.6),
        qaFact: number(env, "EFFECT_QA_FACT_MIN", 0.8),
        qaCitation: number(env, "EFFECT_QA_CITATION_MIN", 0.8),
        extractionRecall: number(env, "EFFECT_EXTRACTION_RECALL_MIN", 0.6),
        extractionRelationRecall: number(env, "EFFECT_EXTRACTION_RELATION_RECALL_MIN", 0.5),
      },
    },
    ui: {
      enabled: text(env, "UI_ENABLED") !== "false",
      headless: text(env, "UI_HEADLESS") !== "false",
    },
    pipeline: {
      enabled: ["true", "1"].includes(text(env, "PIPELINE_ENABLED")),
    },
  };
}

function checkHttpUrl(label, value, errors) {
  if (value === "") {
    errors.push(`${label} is required`);
    return;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      errors.push(`${label} must be http(s): ${value}`);
    }
  } catch {
    errors.push(`${label} is not a valid URL: ${value}`);
  }
}

/** Returns human-readable problems; an empty list means the config is usable. */
export function validateConfig(config) {
  const errors = [];
  checkHttpUrl("MODEL_BASE_URL", config.modelBaseUrl, errors);
  if (config.modelApiKey === "") errors.push("MODEL_API_KEY is required");

  for (const scene of Object.values(config.scenes)) {
    if (scene.model === "") errors.push(`${scene.scene} model name is required`);
    if (scene.baseUrl !== config.modelBaseUrl) checkHttpUrl(`${scene.scene} base_url`, scene.baseUrl, errors);
    if (scene.apiKey === "") errors.push(`${scene.scene} api key is required`);
  }
  if (config.scenes.embedding.dimensions !== EMBED_DIMENSIONS) {
    errors.push(`MODEL_EMBEDDING_DIMENSIONS must be ${EMBED_DIMENSIONS}; the schema fixes vector(1024)`);
  }
  if (config.judge.enabled) {
    checkHttpUrl("JUDGE_BASE_URL", config.judge.baseUrl, errors);
    if (config.judge.model === "") errors.push("JUDGE_MODEL is required when JUDGE_ENABLED=true");
    if (config.judge.apiKey === "") errors.push("JUDGE_API_KEY is required when JUDGE_ENABLED=true");
  }
  if (config.mineru.endpoint !== "") checkHttpUrl("MINERU_ENDPOINT", config.mineru.endpoint, errors);

  for (const [name, value] of Object.entries(config.effect.thresholds)) {
    if (!Number.isFinite(value) || value < 0 || value > 1) errors.push(`effect threshold ${name} must be between 0 and 1`);
  }
  return errors;
}

/** Asks the OS for a free TCP port on loopback. */
export function pickPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}
