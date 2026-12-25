import type { ArtifactContract, StepArtifact } from "@corekg/framework";

/** Pure artifact ledger checks shared by the orchestrator (design §5.5). */

export function artifactContractViolation(message: string): Error {
  return new Error(`artifact_contract_violation: ${message}`);
}

/** Structural check for a runtime artifact; "many" values must be arrays. */
export function isStepArtifact(value: unknown): value is StepArtifact {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.key === "string" &&
    record.key !== "" &&
    typeof record.type === "string" &&
    record.type !== "" &&
    typeof record.schema_version === "string" &&
    record.schema_version !== "" &&
    (record.cardinality === "one" || record.cardinality === "many") &&
    record.value !== undefined &&
    (record.cardinality !== "many" || Array.isArray(record.value))
  );
}

export function artifactMapOf(artifacts: StepArtifact[]): Record<string, StepArtifact> {
  return Object.fromEntries(artifacts.map((artifact) => [artifact.key, artifact]));
}

function assertMatchesContract(contract: ArtifactContract, artifact: StepArtifact): void {
  if (artifact.type !== contract.type) {
    throw artifactContractViolation(
      `type mismatch for ${artifact.key}: expected ${contract.type}, got ${artifact.type}`,
    );
  }
  if (artifact.schema_version !== contract.schemaVersion) {
    throw artifactContractViolation(
      `schema_version mismatch for ${artifact.key}: expected ${contract.schemaVersion}, got ${artifact.schema_version}`,
    );
  }
  if (artifact.cardinality !== contract.cardinality) {
    throw artifactContractViolation(
      `cardinality mismatch for ${artifact.key}: expected ${contract.cardinality}, got ${artifact.cardinality}`,
    );
  }
}

/** Validates handler outputs against the stage's declared output contracts. */
export function validateStepOutputs(
  declared: ArtifactContract[],
  artifacts: StepArtifact[],
): void {
  const seen = new Set<string>();
  for (const artifact of artifacts) {
    if (!isStepArtifact(artifact)) {
      throw artifactContractViolation(
        `invalid artifact structure: ${JSON.stringify(artifact)}`,
      );
    }
    if (seen.has(artifact.key)) {
      throw artifactContractViolation(`duplicate artifact key ${artifact.key}`);
    }
    seen.add(artifact.key);
  }
  const contracts = new Map(declared.map((contract) => [contract.key, contract]));
  for (const artifact of artifacts) {
    const contract = contracts.get(artifact.key);
    if (contract === undefined) {
      throw artifactContractViolation(`undeclared output ${artifact.key}`);
    }
    assertMatchesContract(contract, artifact);
  }
  for (const contract of declared) {
    if (contract.required && !seen.has(contract.key)) {
      throw artifactContractViolation(`missing required output ${contract.key}`);
    }
  }
}

/** Resolves the next step's inputs from run context + produced artifacts. */
export function resolveStepInputs(
  declaredInputs: ArtifactContract[],
  contextArtifacts: Record<string, StepArtifact>,
  producedArtifacts: Record<string, StepArtifact>,
): Record<string, StepArtifact> {
  const available = { ...contextArtifacts, ...producedArtifacts };
  const resolved: Record<string, StepArtifact> = {};
  for (const contract of declaredInputs) {
    const artifact = available[contract.key];
    if (artifact === undefined) {
      if (contract.required) {
        throw artifactContractViolation(`missing required input ${contract.key}`);
      }
      continue;
    }
    assertMatchesContract(contract, artifact);
    resolved[contract.key] = artifact;
  }
  return resolved;
}
