import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Evidence, EvidenceLink, EvidenceType } from "../domain/evidence.js";
import type { EvidenceRepository, NewEvidence, Trx } from "../application/ports.js";

interface EvidenceRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  source_id: string | null;
  document_id: string | null;
  document_version_id: string | null;
  passage_id: string | null;
  block_id: string;
  page: number | null;
  bbox: unknown;
  evidence_type: EvidenceType;
  content: string;
  content_hash: string;
  provenance: unknown;
  confidence: string | null;
  status: Evidence["status"];
  created_at: Date;
}

const evidenceOf = (row: EvidenceRow): Evidence => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  sourceId: row.source_id === null ? null : Number(row.source_id),
  documentId: row.document_id === null ? null : Number(row.document_id),
  documentVersionId:
    row.document_version_id === null ? null : Number(row.document_version_id),
  passageId: row.passage_id === null ? null : Number(row.passage_id),
  blockId: row.block_id,
  page: row.page,
  bbox: row.bbox,
  evidenceType: row.evidence_type,
  content: row.content,
  contentHash: row.content_hash,
  provenance: row.provenance,
  confidence: row.confidence === null ? null : Number(row.confidence),
  status: row.status,
  createdAt: row.created_at,
});

export class PostgresEvidenceRepository implements EvidenceRepository {
  constructor(private readonly db: Db) {}

  async insert(
    input: NewEvidence & {
      publicId: string;
      contentHash: string;
    },
    trx?: Trx,
  ): Promise<Evidence | undefined> {
    const namespaceId = input.namespaceId ?? 0;
    const result = await sql<EvidenceRow>`
      insert into evidences (
        public_id, org_id, namespace_id, source_id, document_id,
        document_version_id, passage_id, block_id, page, bbox, evidence_type,
        content, content_hash, provenance, confidence
      ) values (
        ${input.publicId}, ${input.orgId}, ${namespaceId},
        ${input.sourceId ?? null},
        ${input.documentId ?? null}, ${input.documentVersionId ?? null},
        ${input.passageId ?? null}, ${input.blockId ?? ""}, ${input.page ?? null},
        ${input.bbox === undefined ? null : JSON.stringify(input.bbox)}::jsonb,
        ${input.evidenceType}, ${input.content}, ${input.contentHash},
        ${JSON.stringify(input.provenance ?? {})}::jsonb, ${input.confidence ?? null}
      )
      on conflict (namespace_id, document_version_id, block_id, evidence_type)
        where document_version_id is not null and block_id <> ''
      do update set
        passage_id = excluded.passage_id,
        page = excluded.page,
        bbox = excluded.bbox,
        content = excluded.content,
        content_hash = excluded.content_hash,
        status = 'active'
      returning *
    `.execute(trx ?? this.db);
    return result.rows[0] === undefined ? undefined : evidenceOf(result.rows[0]);
  }

  async findByLocator(
    input: {
      namespaceId: number;
      documentVersionId: number;
      blockId: string;
      evidenceType: EvidenceType;
    },
    trx?: Trx,
  ): Promise<Evidence | undefined> {
    const result = await sql<EvidenceRow>`
      select * from evidences
      where namespace_id = ${input.namespaceId}
        and document_version_id = ${input.documentVersionId}
        and block_id = ${input.blockId}
        and evidence_type = ${input.evidenceType}
      limit 1
    `.execute(trx ?? this.db);
    return result.rows[0] === undefined ? undefined : evidenceOf(result.rows[0]);
  }

  async findById(id: number): Promise<Evidence | undefined> {
    const result = await sql<EvidenceRow>`
      select * from evidences where id = ${id}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : evidenceOf(result.rows[0]);
  }

  async findByPublicId(orgId: number, publicId: string): Promise<Evidence | undefined> {
    const result = await sql<EvidenceRow>`
      select * from evidences where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : evidenceOf(result.rows[0]);
  }

  async listByTarget(
    orgId: number,
    targetType: string,
    targetId: number,
  ): Promise<Evidence[]> {
    const result = await sql<EvidenceRow>`
      select e.* from evidences e
      join evidence_links l on l.evidence_id = e.id
      where e.org_id = ${orgId}
        and l.target_type = ${targetType}
        and l.target_id = ${targetId}
      order by e.id
    `.execute(this.db);
    return result.rows.map(evidenceOf);
  }

  async insertLink(evidenceId: number, link: EvidenceLink, trx?: Trx): Promise<void> {
    await sql`
      insert into evidence_links (evidence_id, target_type, target_id, relation)
      values (${evidenceId}, ${link.targetType}, ${link.targetId}, ${link.relation})
      on conflict do nothing
    `.execute(trx ?? this.db);
  }

  async invalidate(orgId: number, namespaceId: number, ids: number[]): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }
    const result = await sql`
      update evidences set status = 'invalid'
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and id = any(${ids}) and status = 'active'
    `.execute(this.db);
    return Number(result.numAffectedRows ?? 0);
  }

  async invalidateVersionPassages(
    trx: Trx,
    input: { namespaceId: number; documentVersionId: number },
  ): Promise<number> {
    const result = await sql`
      update evidences set status = 'invalid'
      where namespace_id = ${input.namespaceId}
        and document_version_id = ${input.documentVersionId}
        and evidence_type = 'document_passage'
        and status = 'active'
    `.execute(trx);
    return Number(result.numAffectedRows ?? 0);
  }

  async setStatus(id: number, status: "active" | "invalid" | "suspect"): Promise<void> {
    await sql`update evidences set status = ${status} where id = ${id}`.execute(this.db);
  }
}
