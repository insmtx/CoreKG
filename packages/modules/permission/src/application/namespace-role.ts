import type { Id } from "@corekg/shared";

/**
 * Bound reviewer role required by a graph's review-separation config
 * (Task 2.5): `manager` or the stricter `owner`.
 */
export type ReviewerRoleRequirement = "manager" | "owner";

export interface NamespaceRolePort {
  /** Distinct role names bound to the subject in the namespace (org-level included). */
  roleNames(input: {
    orgId: Id;
    namespaceId: Id;
    subjectType: "user" | "api_key";
    subjectId: Id;
  }): Promise<string[]>;
}

/** Pure role hierarchy check: owner covers manager, manager covers manager only. */
export function satisfiesReviewerRole(
  bound: readonly string[],
  required: ReviewerRoleRequirement,
): boolean {
  if (bound.includes("owner")) return true;
  return required === "manager" && bound.includes("manager");
}
