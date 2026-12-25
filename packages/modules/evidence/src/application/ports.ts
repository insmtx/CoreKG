import type { Transaction } from "kysely";
import type { Database } from "@corekg/framework";
import type { Evidence, EvidenceLink, EvidenceType } from "../domain/evidence.js";

export type Trx = Transaction<Database>;

export interface NewEvidence {
  orgId: number;
  namespaceId?: number;
  sourceId?: number | null;
  documentId?: number | null;
  documentVersionId?: number | null;
  passageId?: number | null;
  blockId?: string;
  page?: number | null;
  bbox?: unknown;
  evidenceType: EvidenceType;
  content: string;
  provenance?: unknown;
  confidence?: number | null;
  links?: EvidenceLink[];
}

export interface EvidenceRepository {
  insert(
    input: NewEvidence & { publicId: string; contentHash: string },
    trx?: Trx,
  ): Promise<Evidence | undefined>;
  findByLocator(
    input: {
      namespaceId: number;
      documentVersionId: number;
      blockId: string;
      evidenceType: EvidenceType;
    },
    trx?: Trx,
  ): Promise<Evidence | undefined>;
  findById(id: number): Promise<Evidence | undefined>;
  findByPublicId(orgId: number, publicId: string): Promise<Evidence | undefined>;
  listByTarget(
    orgId: number,
    targetType: string,
    targetId: number,
  ): Promise<Evidence[]>;
  insertLink(evidenceId: number, link: EvidenceLink, trx?: Trx): Promise<void>;
  invalidate(orgId: number, namespaceId: number, ids: number[]): Promise<number>;
  /** Invalidates a version's passage evidence so a republish can replace it atomically. */
  invalidateVersionPassages(
    trx: Trx,
    input: { namespaceId: number; documentVersionId: number },
  ): Promise<number>;
  setStatus(id: number, status: "active" | "invalid" | "suspect"): Promise<void>;
}
