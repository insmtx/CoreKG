import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, validateConfig } from "../../config.mjs";

function baseEnv(overrides = {}) {
  return {
    MODEL_BASE_URL: "https://model.example.com/v1",
    MODEL_API_KEY: "secret",
    MODEL_QA_MODEL: "qa-model",
    MODEL_EMBEDDING_MODEL: "embed-model",
    MODEL_RERANK_MODEL: "rerank-model",
    MODEL_EXTRACTION_MODEL: "extract-model",
    MODEL_EMBEDDING_DIMENSIONS: "1024",
    ...overrides,
  };
}

test("accepts a complete config", () => {
  assert.deepEqual(validateConfig(loadConfig(baseEnv())), []);
});

test("reports a missing base url", () => {
  const errors = validateConfig(loadConfig(baseEnv({ MODEL_BASE_URL: "" })));
  assert.ok(errors.some((item) => item.includes("MODEL_BASE_URL")));
});

test("reports a missing api key", () => {
  const errors = validateConfig(loadConfig(baseEnv({ MODEL_API_KEY: "" })));
  assert.ok(errors.some((item) => item.includes("MODEL_API_KEY")));
});

test("reports a missing scene model", () => {
  const errors = validateConfig(loadConfig(baseEnv({ MODEL_RERANK_MODEL: "" })));
  assert.ok(errors.some((item) => item.includes("rerank model")));
});

test("rejects a non-1024 embedding dimension", () => {
  const errors = validateConfig(loadConfig(baseEnv({ MODEL_EMBEDDING_DIMENSIONS: "768" })));
  assert.ok(errors.some((item) => item.includes("1024")));
});

test("rejects a non-http base url", () => {
  const errors = validateConfig(loadConfig(baseEnv({ MODEL_BASE_URL: "file:///tmp/model" })));
  assert.ok(errors.some((item) => item.includes("http(s)")));
});

test("reuses the QA scene for judge when JUDGE_MODEL is empty", () => {
  const config = loadConfig(baseEnv());
  assert.equal(config.judge.model, "qa-model");
  assert.equal(config.judge.reusedQa, true);
});

test("skips judge validation when disabled", () => {
  const errors = validateConfig(loadConfig(baseEnv({ JUDGE_ENABLED: "false", JUDGE_BASE_URL: "" })));
  assert.deepEqual(errors, []);
});

test("pipeline suite is gated by PIPELINE_ENABLED", () => {
  assert.equal(loadConfig(baseEnv()).pipeline.enabled, false);
  assert.equal(loadConfig(baseEnv({ PIPELINE_ENABLED: "true" })).pipeline.enabled, true);
  assert.equal(loadConfig(baseEnv({ PIPELINE_ENABLED: "1" })).pipeline.enabled, true);
});
