import { sql } from "kysely";
import { createId, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { PublishAction, PublishRecord, PublishTarget, ReviewDecision } from "../domain/curation.js";
import type { CurationRepository, NewPublishRecord } from "../application/ports.js";

interface PublishRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  target_type: string;
  target_id: string;
  target_public_id: string;
  version: number;
  action: string;
  published_by: string | null;
  evidence_ids: string[];
  reason: string;
  created_at: Date;
}

export class PostgresCurationRepository implements CurationRepository {
  constructor(private readonly db: Db) {}

  async decide(input: {
    orgId: Id;
    namespaceId: Id;
    candidateId: Id;
    decision: ReviewDecision;
    reason: string;
    decidedBy: Id;
  }): Promise<void> {
    await sql`
      insert into review_tasks (
        public_id, org_id, namespace_id, candidate_id, status, decision, reason,
        decided_by, decided_at
      ) values (
        ${createId()}, ${input.orgId}, ${input.namespaceId},
        ${input.candidateId}, 'decided', ${input.decision}, ${input.reason},
        ${input.decidedBy}, now()
      )
      on conflict (candidate_id) do update set
        namespace_id = excluded.namespace_id,
        status = 'decided',
        decision = excluded.decision,
        reason = excluded.reason,
        decided_by = excluded.decided_by,
        decided_at = now(),
        updated_at = now()
    `.execute(this.db);
  }

  async insertPublishRecord(input: NewPublishRecord): Promise<{ id: Id; publicId: string }> {
    const publicId = createId();
    const result = await sql<{ id: string }>`
      insert into publish_records (
        public_id, org_id, namespace_id, target_type, target_id, target_public_id,
        version, action, published_by, evidence_ids, reason
      ) values (
        ${publicId}, ${input.orgId}, ${input.namespaceId},
        ${input.targetType},
        ${input.targetId}, ${input.targetPublicId}, ${input.version}, ${input.action},
        ${input.publishedBy}, ${input.evidenceIds}, ${input.reason}
      )
      returning id
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error("publish record insert lost its row");
    }
    return { id: Number(row.id), publicId };
  }

  async listPublishRecords(input: {
    orgId: Id;
    namespaceId: Id;
    limit: number;
  }): Promise<PublishRecord[]> {
    const result = await sql<PublishRow>`
      select id, public_id, org_id, namespace_id,
             target_type, target_id, target_public_id, version, action, published_by,
             evidence_ids, reason, created_at
      from publish_records
      where org_id = ${input.orgId}
        and namespace_id = ${input.namespaceId}
      order by id desc
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map((row) => ({
      id: Number(row.id),
      publicId: row.public_id,
      orgId: Number(row.org_id),
      namespaceId: Number(row.namespace_id),
      targetType: row.target_type as PublishTarget,
      targetId: Number(row.target_id),
      targetPublicId: row.target_public_id,
      version: row.version,
      action: row.action as PublishAction,
      publishedBy: row.published_by === null ? null : Number(row.published_by),
      evidenceIds: row.evidence_ids.map(Number),
      reason: row.reason,
      createdAt: row.created_at,
    }));
  }
}
