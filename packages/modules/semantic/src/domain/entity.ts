import type { Id } from "@corekg/shared";
import type { KnowledgeStatus, Visibility } from "./status.js";

export function normalizeEntityName(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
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
}
