/** Lifecycle shared by every knowledge object. Graph queries only see `published`. */
export type KnowledgeStatus =
  | "proposed"
  | "reviewing"
  | "verified"
  | "published"
  | "rejected"
  | "conflicted"
  | "deprecated";

/** `space` is visible to the whole space; `restricted` needs an ACL grant. */
export type Visibility = "space" | "restricted";
