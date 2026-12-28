import { AppError } from "@corekg/framework";
import type { ValidationResult } from "./ports.js";

/**
 * Shared write-gate helper (task 2.1): any error-severity ontology rule
 * violation throws the canonical 422 `ontology_rule_violation` with per-rule
 * details. Structural failures keep each caller's existing mapping, so this
 * only intercepts rule violations and leaves other codes untouched.
 */
export function assertNoRuleViolations(result: ValidationResult, objectPublicId?: string): void {
  const violations = result.errors.filter((error) => error.code === "ontology_rule_violation");
  if (violations.length === 0) return;
  throw new AppError("ontology_rule_violation", 422, "ontology rule violation", {
    violations: violations.map((violation) => ({
      rule_id: violation.ruleId,
      rule_kind: violation.ruleKind,
      message: violation.message,
      field: violation.field,
      object: {
        type: violation.objectType,
        ...(objectPublicId === undefined ? {} : { public_id: objectPublicId }),
      },
    })),
  });
}