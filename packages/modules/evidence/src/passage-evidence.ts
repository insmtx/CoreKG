import type { Db } from "@corekg/framework";
import { EvidenceService } from "./application/evidence-service.js";
import { PostgresEvidenceRepository } from "./infrastructure/postgres-evidence.repository.js";

/** Structural input for passage evidence; mirrors the passage module's port. */
export interface PassageEvidenceInput {
  orgId: number;
  spaceId: number;
  documentId: number;
  documentVersionId: number;
  passageId: number;
  blockId: string;
  page: number | null;
  bbox: unknown;
  content: string;
}

/**
 * Adapter used by indexing. It deliberately has no dependency on the passage
 * module: the caller passes plain objects and evidence owns the write.
 */
export function createPassageEvidenceWriter(db: Db): {
  writePassages(items: PassageEvidenceInput[]): Promise<void>;
} {
  const service = new EvidenceService(new PostgresEvidenceRepository(db));
  return {
    async writePassages(items) {
      await service.createBatch(
        items.map((item) => ({
          orgId: item.orgId,
          spaceId: item.spaceId,
          documentId: item.documentId,
          documentVersionId: item.documentVersionId,
          passageId: item.passageId,
          blockId: item.blockId,
          page: item.page,
          bbox: item.bbox,
          evidenceType: "document_passage" as const,
          content: item.content,
        })),
      );
    },
  };
}
