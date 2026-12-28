import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { ResolutionMatchDataPort } from "../application/resolution-matcher.js";
import type { MatchEntitySnapshot, NeighborRef } from "../domain/resolution-match.js";
import type { KnowledgeStatus } from "../domain/status.js";

interface SnapshotRow {
  id: string;
  class_id: string;
  class_key: string | null;
  canonical_name: string;
  normalized_name: string;
  properties: Record<string, unknown>;
  status: string;
  merged_into: string | null;
}

/**
 * Snapshot reads for the resolution matcher; no writes, no ACL surface.
 * Every lookup is org/namespace-scoped as defense in depth: a wrong id from a
 * payload can never read another tenant's rows.
 */
export class PostgresResolutionMatchData implements ResolutionMatchDataPort {
  constructor(private readonly db: Db) {}

  async entitySnapshot(input: {
    orgId: Id;
    namespaceId: Id;
    entityId: Id;
  }): Promise<MatchEntitySnapshot | undefined> {
    const result = await sql<SnapshotRow>`
      select e.id, e.class_id, coalesce(e.class_key, lower(c.name)) as class_key,
             e.canonical_name, e.normalized_name, e.properties, e.status, e.merged_into
      from entities e
      join ontology_classes c on c.id = e.class_id
      where e.id = ${input.entityId}
        and e.org_id = ${input.orgId} and e.namespace_id = ${input.namespaceId}
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    const aliases = await sql<{ normalized_alias: string }>`
      select normalized_alias from entity_aliases
      where entity_id = ${input.entityId}
        and org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
      order by id
    `.execute(this.db);
    const description = row.properties.description;
    return {
      id: Number(row.id),
      classId: Number(row.class_id),
      classKey: row.class_key,
      canonicalName: row.canonical_name,
      normalizedName: row.normalized_name,
      aliases: aliases.rows.map((alias) => alias.normalized_alias),
      properties: row.properties,
      status: row.status as KnowledgeStatus,
      mergedInto: row.merged_into === null ? null : Number(row.merged_into),
      description: typeof description === "string" ? description : "",
    };
  }

  async publishedNeighbors(input: {
    orgId: Id;
    namespaceId: Id;
    entityId: Id;
  }): Promise<NeighborRef[]> {
    const result = await sql<{ relation_key: string; nid: string }>`
      select relation_key, object_id as nid
      from relations
      where subject_id = ${input.entityId} and status = 'published' and relation_key is not null
        and org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
      union
      select relation_key, subject_id as nid
      from relations
      where object_id = ${input.entityId} and status = 'published' and relation_key is not null
        and org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
    `.execute(this.db);
    return result.rows.map((row) => ({
      relationKey: row.relation_key,
      neighborId: Number(row.nid),
    }));
  }

  async relationEndpoints(input: {
    orgId: Id;
    namespaceId: Id;
    relationId: Id;
  }): Promise<{ subjectId: Id; objectId: Id } | undefined> {
    const result = await sql<{ subject_id: string; object_id: string }>`
      select subject_id, object_id from relations
      where id = ${input.relationId}
        and org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return { subjectId: Number(row.subject_id), objectId: Number(row.object_id) };
  }
}
