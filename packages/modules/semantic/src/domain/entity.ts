import { createHash } from "node:crypto";
import type { Id } from "@corekg/shared";
import { canonicalJson } from "./resolution-match.js";
import type { KnowledgeStatus, Visibility } from "./status.js";

export function normalizeEntityName(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The content an entity vector projects; shared by index writes and read verification. */
export interface EntityContent {
  canonicalName: string;
  normalizedName: string;
  classId: Id;
  classKey: string | null;
  properties: Record<string, unknown>;
  /** Normalized aliases; order and duplicates do not affect the hash. */
  aliases: string[];
}

/** Deterministic SHA-256 over the canonical content (design ruling: no entities.content_hash column). */
export function entityContentHash(content: EntityContent): string {
  return createHash("sha256")
    .update(
      canonicalJson({
        canonicalName: content.canonicalName,
        normalizedName: content.normalizedName,
        classId: content.classId,
        classKey: content.classKey,
        properties: content.properties,
        aliases: [...new Set(content.aliases)].sort(),
      }),
    )
    .digest("hex");
}

/** Embedding input: canonical name plus distinct normalized aliases, stable order. */
export function entityEmbeddingText(canonicalName: string, aliases: string[]): string {
  const normalized = normalizeEntityName(canonicalName);
  const extra = [...new Set(aliases.map(normalizeEntityName))]
    .filter((alias) => alias !== "" && alias !== normalized)
    .sort();
  return extra.length === 0 ? canonicalName : `${canonicalName} (${extra.join(", ")})`;
}

/** Alias provenance: manual edits, extraction, merge migration (design §6.2). */
export type AliasSource = "manual" | "extraction" | "merge";

export interface EntityAlias {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  entityId: Id;
  alias: string;
  normalizedAlias: string;
  source: AliasSource;
  createdAt: Date;
}

export interface Entity {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  classId: Id;
  /** Logical class key stamped from the bound EOV; null only on legacy rows. */
  classKey: string | null;
  /** Denormalized for API responses; empty when the row was just inserted. */
  className: string;
  canonicalName: string;
  normalizedName: string;
  properties: Record<string, unknown>;
  visibility: Visibility;
  mergedInto: Id | null;
  /** Public id of the merge target, resolved by the repository. */
  mergedIntoPublicId: string | null;
  version: number;
  status: KnowledgeStatus;
  confidence: number | null;
  /** Row creation time; optional so non-repository constructions stay valid. */
  createdAt?: Date;
}
