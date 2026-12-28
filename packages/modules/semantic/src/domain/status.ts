/**
 * Lifecycle shared by every knowledge object. Graph queries see live rows:
 * `published` (current writes) and `active` (stage-0 normalized legacy rows).
 * `merged` ⇔ `merged_into IS NOT NULL` (database-enforced).
 */
export type KnowledgeStatus =
  | "proposed"
  | "reviewing"
  | "verified"
  | "published"
  | "rejected"
  | "conflicted"
  | "deprecated"
  | "active"
  | "merged";

/** `space` is visible to the whole space; `restricted` needs an ACL grant. */
export type Visibility = "space" | "restricted";
