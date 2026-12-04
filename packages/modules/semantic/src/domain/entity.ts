import type { Id } from "@corekg/shared";
import type { KnowledgeStatus, Visibility } from "./status.js";

export function normalizeEntityName(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export interface Entity {
  id: Id;
  publicId: string;
  orgId: Id;
  spaceId: Id;
  classId: Id;
  canonicalName: string;
  normalizedName: string;
  properties: Record<string, unknown>;
  visibility: Visibility;
  mergedInto: Id | null;
  version: number;
  status: KnowledgeStatus;
  confidence: number | null;
}
