import { describe, expect, it } from "vitest";
import { ARTIFACTS } from "@corekg/contracts";
import type { StepArtifact } from "@corekg/framework";
import {
  artifactMapOf,
  isStepArtifact,
  resolveStepInputs,
  validateStepOutputs,
} from "../src/domain/artifacts.js";
import { DOCUMENT_VERSION, IR, PUBLISHED_VERSION } from "../src/domain/profile.js";

const ir: StepArtifact = {
  key: "ir",
  type: ARTIFACTS.ir.type,
  schema_version: "1.0",
  cardinality: "one",
  value: { ir_uri: "file:///ir.json" },
};

const documentVersion: StepArtifact = {
  key: "document_version",
  type: ARTIFACTS.documentVersion.type,
  schema_version: "1.0",
  cardinality: "one",
  value: { document_version_id: "4", document_id: "3", content_kind: "text", actor_id: 0 },
};

describe("validateStepOutputs", () => {
  it("accepts artifacts matching the declared contracts", () => {
    expect(() => validateStepOutputs([ARTIFACTS.ir], [ir])).not.toThrow();
  });

  it("allows optional outputs to be absent", () => {
    const optional = { ...ARTIFACTS.ir, key: "extra", required: false };
    expect(() => validateStepOutputs([ARTIFACTS.ir, optional], [ir])).not.toThrow();
  });

  it("rejects missing required outputs", () => {
    expect(() => validateStepOutputs([ARTIFACTS.ir], [])).toThrow(
      /artifact_contract_violation: missing required output ir/,
    );
  });

  it("rejects undeclared keys", () => {
    expect(() => validateStepOutputs([ARTIFACTS.ir], [ir, documentVersion])).toThrow(
      /artifact_contract_violation: undeclared output document_version/,
    );
  });

  it("rejects duplicate keys", () => {
    expect(() => validateStepOutputs([ARTIFACTS.ir], [ir, ir])).toThrow(
      /artifact_contract_violation: duplicate artifact key ir/,
    );
  });

  it("rejects type, schema_version and cardinality mismatches", () => {
    expect(() => validateStepOutputs([ARTIFACTS.ir], [{ ...ir, type: "wrong" }])).toThrow(
      /artifact_contract_violation: type mismatch for ir/,
    );
    expect(() =>
      validateStepOutputs([ARTIFACTS.ir], [{ ...ir, schema_version: "2.0" }]),
    ).toThrow(/artifact_contract_violation: schema_version mismatch for ir/);
    expect(() =>
      validateStepOutputs([ARTIFACTS.ir], [{ ...ir, cardinality: "many", value: [ir.value] }]),
    ).toThrow(/artifact_contract_violation: cardinality mismatch for ir/);
  });

  it("rejects structurally invalid artifacts", () => {
    expect(() => validateStepOutputs([ARTIFACTS.ir], [{ key: "ir" } as StepArtifact])).toThrow(
      /artifact_contract_violation: invalid artifact structure/,
    );
    expect(() =>
      validateStepOutputs([ARTIFACTS.ir], [{ ...ir, cardinality: "many" } as StepArtifact]),
    ).toThrow(/artifact_contract_violation/);
  });
});

describe("resolveStepInputs", () => {
  it("merges context and produced artifacts, produced wins", () => {
    const produced = { ...documentVersion, value: { document_version_id: "9" } };
    const resolved = resolveStepInputs(
      [ARTIFACTS.documentVersion, ARTIFACTS.ir],
      { document_version: documentVersion },
      { document_version: produced, ir },
    );
    expect(resolved).toEqual({ document_version: produced, ir });
  });

  it("filters to declared inputs only", () => {
    const resolved = resolveStepInputs([ARTIFACTS.ir], { document_version: documentVersion }, { ir });
    expect(resolved).toEqual({ ir });
  });

  it("throws on missing required inputs", () => {
    expect(() => resolveStepInputs([ARTIFACTS.passages], {}, {})).toThrow(
      /artifact_contract_violation: missing required input passages/,
    );
  });

  it("skips absent optional inputs", () => {
    const optional = { ...ARTIFACTS.passages, required: false };
    expect(resolveStepInputs([optional], {}, {})).toEqual({});
  });

  it("validates contract match of resolved artifacts", () => {
    expect(() => resolveStepInputs([ARTIFACTS.ir], {}, { ir: { ...ir, type: "wrong" } })).toThrow(
      /artifact_contract_violation: type mismatch for ir/,
    );
  });
});

describe("domain artifact contract mirrors", () => {
  // The domain layer cannot import @corekg/contracts (dependency boundary), so
  // profile.ts keeps local copies; this drift test keeps them aligned.
  it("match ARTIFACTS for every mirrored key", () => {
    expect(DOCUMENT_VERSION).toEqual(ARTIFACTS.documentVersion);
    expect(IR).toEqual(ARTIFACTS.ir);
    expect(PUBLISHED_VERSION).toEqual(ARTIFACTS.publishedVersion);
  });
});

describe("artifact helpers", () => {
  it("maps artifacts by key", () => {
    expect(artifactMapOf([documentVersion, ir])).toEqual({
      document_version: documentVersion,
      ir,
    });
  });

  it("checks structural validity", () => {
    expect(isStepArtifact(ir)).toBe(true);
    expect(isStepArtifact(null)).toBe(false);
    expect(isStepArtifact({ ...ir, value: undefined })).toBe(false);
    expect(isStepArtifact({ ...ir, cardinality: "many" })).toBe(false);
    expect(isStepArtifact({ ...ir, cardinality: "many", value: [] })).toBe(true);
  });
});
