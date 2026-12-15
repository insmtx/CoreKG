export const EVIDENCE_TYPES = [
  "document_passage",
  "table_cell",
  "figure",
  "extractor_output",
  "human_input",
] as const;
export type EvidenceType = (typeof EVIDENCE_TYPES)[number];

export const EVIDENCE_STATUSES = ["active", "invalid", "suspect"] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

export const LINK_TARGETS = ["entity", "relation", "fact", "event", "passage"] as const;
export type LinkTarget = (typeof LINK_TARGETS)[number];

export interface EvidenceLink {
  targetType: LinkTarget;
  targetId: number;
  relation: string;
}

export interface Evidence {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  sourceId: number | null;
  documentId: number | null;
  documentVersionId: number | null;
  passageId: number | null;
  blockId: string;
  page: number | null;
  bbox: unknown;
  evidenceType: EvidenceType;
  content: string;
  contentHash: string;
  provenance: unknown;
  confidence: number | null;
  status: EvidenceStatus;
  createdAt: Date;
}

export type VerifyResult = "ok" | "mismatch";

/** Only a located block inside a version participates in the unique locator. */
export function hasLocator(evidence: {
  documentVersionId: number | null;
  blockId: string;
}): boolean {
  return evidence.documentVersionId !== null && evidence.blockId !== "";
}
