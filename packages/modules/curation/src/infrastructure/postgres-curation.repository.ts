import { sql } from "kysely";
import { createId, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  PublishAction,
  PublishRecordActorType,
  PublishTarget,
  ReviewDecision,
} from "../domain/curation.js";
import type {
  CurationRepository,
  GraphObjectSnapshot,
  NewPublishRecord,
  PublishRecord,
} from "../application/ports.js";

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
  changed_by_public_id: string | null;
  evidence_ids: string[];
  reason: string;
  created_at: Date;
  snapshot_before: GraphObjectSnapshot | null;
  snapshot_after: GraphObjectSnapshot | null;
  effective_ontology_version_id: string | null;
  effective_ontology_public_id: string | null;
  actor_type: string;
  auto: boolean;
  policy_hash: string | null;
  restored_from: string | null;
  restored_from_public_id: string | null;
}

const PUBLISH_RECORD_SELECT = sql`
  select pr.id, pr.public_id, pr.org_id, pr.namespace_id,
         pr.target_type, pr.target_id, pr.target_public_id, pr.version, pr.action,
         pr.published_by, u.public_id as changed_by_public_id,
         pr.evidence_ids, pr.reason, pr.created_at,
         pr.snapshot_before, pr.snapshot_after,
         pr.effective_ontology_version_id, eov.public_id as effective_ontology_public_id,
         pr.actor_type, pr.auto, pr.policy_hash,
         pr.restored_from, src.public_id as restored_from_public_id
  from publish_records pr
  left join users u on u.id = pr.published_by
  left join ontology_effective_versions eov on eov.id = pr.effective_ontology_version_id
  left join publish_records src on src.id = pr.restored_from
`;

function toPublishRecord(row: PublishRow): PublishRecord {
  return {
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
    changedByPublicId: row.changed_by_public_id,
    evidenceIds: row.evidence_ids.map(Number),
    reason: row.reason,
    createdAt: row.created_at,
    snapshotBefore: row.snapshot_before,
    snapshotAfter: row.snapshot_after,
    effectiveOntologyVersionId:
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id),
    effectiveOntologyPublicId: row.effective_ontology_public_id,
    actorType: row.actor_type as PublishRecordActorType,
    auto: row.auto,
    policyHash: row.policy_hash,
    restoredFrom: row.restored_from === null ? null : Number(row.restored_from),
    restoredFromPublicId: row.restored_from_public_id,
  };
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
        version, action, published_by, evidence_ids, reason,
        snapshot_before, snapshot_after, effective_ontology_version_id,
        actor_type, auto, policy_hash, restored_from
      ) values (
        ${publicId}, ${input.orgId}, ${input.namespaceId},
        ${input.targetType},
        ${input.targetId}, ${input.targetPublicId}, ${input.version}, ${input.action},
        ${input.publishedBy}, ${input.evidenceIds}, ${input.reason},
        ${input.snapshotBefore === null ? null : JSON.stringify(input.snapshotBefore)}::jsonb,
        ${input.snapshotAfter === null ? null : JSON.stringify(input.snapshotAfter)}::jsonb,
        ${input.effectiveOntologyVersionId},
        ${input.actorType}, ${input.auto}, ${input.policyHash}, ${input.restoredFrom ?? null}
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
    targetType?: PublishTarget;
    targetPublicId?: string;
    action?: PublishAction;
    cursor?: Id;
    limit: number;
  }): Promise<{ items: PublishRecord[]; nextCursor: string | null }> {
    const result = await sql<PublishRow>`
      ${PUBLISH_RECORD_SELECT}
      where pr.org_id = ${input.orgId}
        and pr.namespace_id = ${input.namespaceId}
        ${input.targetType === undefined ? sql`` : sql`and pr.target_type = ${input.targetType}`}
        ${input.targetPublicId === undefined ? sql`` : sql`and pr.target_public_id = ${input.targetPublicId}`}
        ${input.action === undefined ? sql`` : sql`and pr.action = ${input.action}`}
        ${input.cursor === undefined ? sql`` : sql`and pr.id < ${input.cursor}`}
      order by pr.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    const rows = result.rows.slice(0, input.limit).map(toPublishRecord);
    const nextCursor =
      result.rows.length > input.limit && rows.length > 0
        ? String(result.rows[input.limit - 1]!.id)
        : null;
    return { items: rows, nextCursor };
  }

  async findPublishRecord(orgId: Id, publicId: string): Promise<PublishRecord | undefined> {
    const result = await sql<PublishRow>`
      ${PUBLISH_RECORD_SELECT}
      where pr.org_id = ${orgId} and pr.public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toPublishRecord(row);
  }
}
