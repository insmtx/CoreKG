import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  ResolutionMatchDataPort,
} from "../application/resolution-matcher.js";
import type { MatchEntitySnapshot, NeighborRef } from "../domain/resolution-match.js";
import { PostgresEntityRepository } from "./postgres-entity.repository.js";

/** Snapshot reads for the resolution matcher; no writes, no ACL surface. */
export class PostgresResolutionMatchData implements ResolutionMatchDataPort {
  constructor(private readonly db: Db) {}

  async entitySnapshot(entityId: Id): Promise<MatchEntitySnapshot | undefined> {
    const entities = new PostgresEntityRepository(this.db);
    const entity = await entities.findById(entityId);
    if (entity === undefined) return undefined;
    const aliases = await entities.listAliases(entityId);
    const description = entity.properties.description;
    return {
      id: entity.id,
      classId: entity.classId,
      classKey: entity.classKey,
      canonicalName: entity.canonicalName,
      normalizedName: entity.normalizedName,
      aliases: aliases.map((alias) => alias.normalizedAlias),
      properties: entity.properties,
      status: entity.status,
      mergedInto: entity.mergedInto,
      description: typeof description === "string" ? description : "",
    };
  }

  async publishedNeighbors(entityId: Id): Promise<NeighborRef[]> {
    const result = await sql<{ relation_key: string; nid: string }>`
      select relation_key, object_id as nid
      from relations
      where subject_id = ${entityId} and status = 'published' and relation_key is not null
      union
      select relation_key, subject_id as nid
      from relations
      where object_id = ${entityId} and status = 'published' and relation_key is not null
    `.execute(this.db);
    return result.rows.map((row) => ({
      relationKey: row.relation_key,
      neighborId: Number(row.nid),
    }));
  }

  async relationEndpoints(relationId: Id): Promise<{ subjectId: Id; objectId: Id } | undefined> {
    const result = await sql<{ subject_id: string; object_id: string }>`
      select subject_id, object_id from relations where id = ${relationId}
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return { subjectId: Number(row.subject_id), objectId: Number(row.object_id) };
  }
}
