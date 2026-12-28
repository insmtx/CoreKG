import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { PublishRecordView } from "../application/graph-query-ports.js";
import type {
  HistoryTargetType,
  ObjectHistoryOperation,
  ObjectHistoryRepository,
} from "../application/object-history-service.js";

/**
 * History reads scoped to one org+namespace. Records reuse the publish-record
 * projection (public ids only); operations join the per-object change rows.
 */
export class PostgresObjectHistoryRepository implements ObjectHistoryRepository {
  constructor(private readonly db: Db) {}

  async publishRecordsFor(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: HistoryTargetType;
    targetPublicId: string;
    limit: number;
  }): Promise<PublishRecordView[]> {
    const result = await sql<{
      public_id: string;
      target_type: string;
      target_public_id: string;
      version: number;
      action: string;
      actor_public_id: string | null;
      reason: string;
      created_at: Date;
      effective_ontology_public_id: string | null;
      actor_type: string;
      auto: boolean;
      policy_hash: string | null;
      restored_from_public_id: string | null;
    }>`
      select pr.public_id, pr.target_type, pr.target_public_id, pr.version, pr.action,
             u.public_id as actor_public_id, pr.reason, pr.created_at,
             eov.public_id as effective_ontology_public_id,
             pr.actor_type, pr.auto, pr.policy_hash,
             src.public_id as restored_from_public_id
      from publish_records pr
      left join users u on u.id = pr.published_by
      left join ontology_effective_versions eov on eov.id = pr.effective_ontology_version_id
      left join publish_records src on src.id = pr.restored_from
      where pr.org_id = ${input.orgId}
        and pr.namespace_id = ${input.namespaceId}
        and pr.target_type = ${input.targetType}
        and pr.target_public_id = ${input.targetPublicId}
      order by pr.id desc
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map((row) => ({
      publicId: row.public_id,
      targetType: row.target_type as PublishRecordView["targetType"],
      targetPublicId: row.target_public_id,
      version: row.version,
      action: row.action,
      actorPublicId: row.actor_public_id,
      reason: row.reason,
      createdAt: row.created_at,
      effectiveOntologyPublicId: row.effective_ontology_public_id,
      actorType: row.actor_type as PublishRecordView["actorType"],
      auto: row.auto,
      policyHash: row.policy_hash,
      restoredFromPublicId: row.restored_from_public_id,
    }));
  }

  async entityOperationsFor(input: {
    orgId: Id;
    namespaceId: Id;
    targetPublicId: string;
    limit: number;
  }): Promise<ObjectHistoryOperation[]> {
    const result = await sql<{
      public_id: string;
      operation_type: string;
      change_action: string;
      before_version: string | null;
      after_version: string | null;
      revert_status: string;
      created_at: Date;
    }>`
      select o.public_id, o.operation_type, c.change_action,
             c.before_version, c.after_version, c.revert_status, o.created_at
      from entity_operation_changes c
      join entity_operations o on o.id = c.operation_id
      where o.org_id = ${input.orgId}
        and o.namespace_id = ${input.namespaceId}
        and c.target_type = 'entity'
        and c.target_public_id = ${input.targetPublicId}
      order by o.id desc, c.id desc
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map((row) => ({
      publicId: row.public_id,
      operationType: row.operation_type,
      changeAction: row.change_action,
      beforeVersion: row.before_version === null ? null : Number(row.before_version),
      afterVersion: row.after_version === null ? null : Number(row.after_version),
      revertStatus: row.revert_status,
      createdAt: row.created_at,
    }));
  }

  async latestRecordNamespace(
    orgId: Id,
    targetType: HistoryTargetType,
    targetPublicId: string,
  ): Promise<Id | undefined> {
    const result = await sql<{ namespace_id: string }>`
      select namespace_id from publish_records
      where org_id = ${orgId}
        and target_type = ${targetType}
        and target_public_id = ${targetPublicId}
      order by id desc
      limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : Number(row.namespace_id);
  }
}
