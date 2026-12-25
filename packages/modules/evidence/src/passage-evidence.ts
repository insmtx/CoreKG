import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import { EvidenceService } from "./application/evidence-service.js";
import type { Trx } from "./application/ports.js";
import { PostgresEvidenceRepository } from "./infrastructure/postgres-evidence.repository.js";

/** Structural input for passage evidence; mirrors the passage module's port. */
export interface PassageEvidenceInput {
  orgId: number;
  namespaceId?: number;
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
  writePassages(items: PassageEvidenceInput[], trx?: Trx): Promise<void>;
  invalidateVersionPassages(
    trx: Trx,
    input: { namespaceId: number; documentVersionId: number },
  ): Promise<number>;
} {
  const service = new EvidenceService(new PostgresEvidenceRepository(db));
  return {
    async writePassages(items, trx) {
      await service.createBatch(
        items.map((item) => {
          const namespaceId = item.namespaceId;
          if (namespaceId === undefined) {
            throw new Error("namespace_id_required");
          }
          return {
          orgId: item.orgId,
          namespaceId,
          documentId: item.documentId,
          documentVersionId: item.documentVersionId,
          passageId: item.passageId,
          blockId: item.blockId,
          page: item.page,
          bbox: item.bbox,
          evidenceType: "document_passage" as const,
          content: item.content,
          };
        }),
        trx,
      );
    },
    async invalidateVersionPassages(trx, input) {
      return service.invalidateVersionPassages(trx, input);
    },
  };
}

export interface PassageEvidenceRef {
  publicId: string;
  type: string;
  page: number | null;
  blockId: string;
}

/** Batched evidence lookup for retrieval; one query for all passages. */
export function createPassageEvidenceLookup(db: Db): {
  byPassages(input: {
    orgId: number;
    passageIds: number[];
  }): Promise<Map<number, PassageEvidenceRef[]>>;
} {
  return {
    async byPassages({ orgId, passageIds }) {
      const grouped = new Map<number, PassageEvidenceRef[]>();
      if (passageIds.length === 0) {
        return grouped;
      }
      const rows = await sql<{
        passage_id: string;
        public_id: string;
        evidence_type: string;
        page: number | null;
        block_id: string;
      }>`
        select passage_id, public_id, evidence_type, page, block_id
        from evidences
        where org_id = ${orgId}
          and passage_id = any(${passageIds}::bigint[])
          and status = 'active'
        order by id
      `.execute(db);
      for (const row of rows.rows) {
        const passageId = Number(row.passage_id);
        const list = grouped.get(passageId) ?? [];
        list.push({
          publicId: row.public_id,
          type: row.evidence_type,
          page: row.page,
          blockId: row.block_id,
        });
        grouped.set(passageId, list);
      }
      return grouped;
    },
  };
}
