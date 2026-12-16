import { describe, expect, it } from "vitest";
import {
  SOURCE_REF_PATTERN,
  configSecretError,
  isAllowedSourceRef,
} from "../src/config/secret-ref.js";

describe("secret refs", () => {
  it("requires *_ref values to start with SOURCE_", () => {
    expect(configSecretError({ token_ref: "MODEL_KEY" })).toBe(
      "token_ref_must_start_with_SOURCE_",
    );
    expect(configSecretError({ token_ref: "SOURCE_API_KEY" })).toBeUndefined();
  });

  it("rejects literal secret values", () => {
    expect(configSecretError({ password: "x" })).toBe("password_must_use_a_SOURCE_ref");
    expect(configSecretError({ nested: { api_key: "x" } })).toBe(
      "api_key_must_use_a_SOURCE_ref",
    );
    expect(configSecretError({ password: "" })).toBeUndefined();
  });

  it("exposes the SOURCE_ pattern helpers", () => {
    expect(isAllowedSourceRef("SOURCE_API_KEY")).toBe(true);
    expect(isAllowedSourceRef("MODEL_KEY")).toBe(false);
    expect(SOURCE_REF_PATTERN.test("SOURCE_A")).toBe(true);
  });
});
