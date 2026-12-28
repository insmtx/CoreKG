import { sql, type RawBuilder } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { entityContentHash } from "../domain/entity.js";
import type {
  GraphEvidenceRow,
  GraphKeywordHit,
  GraphKeywordQuery,
  GraphScanTarget,
  GraphSearchKind,
  GraphSearchRepository,
  GraphVectorHit,
  GraphVectorNeighborQuery,
  GraphVectorRow,
  GraphVectorTarget,
  GraphVectorUpsert,
} from "../application/graph-search-port.js";
import type { ReadAcl } from "../application/ports.js";

const vectorOf = (embedding: number[]): string => JSON.stringify(embedding);

const entityReadable = (acl: ReadAcl): RawBuilder<boolean> =>
  acl.readFilter.readableSql("entity", acl.caller, "e");

/** Live published endpoint/subject entities, readable by the caller. */
const endpointReadable = (acl: ReadAcl, idRef: RawBuilder<unknown>): RawBuilder<boolean> => sql`
  exists (
    select 1 from entities e
    where e.id = ${idRef}
      and e.status in ('active', 'published')
      and e.merged_into is null
      and ${entityReadable(acl)}
  )
`;

/** Live-row predicate per kind, over the kind's authoritative alias. */
function liveFilter(kind: GraphSearchKind, acl: ReadAcl): RawBuilder<unknown> {
  switch (kind) {
    case "entity":
      return sql`
        e.merged_into is null
        and e.status not in ('merged', 'deprecated', 'rejected')
        and ${entityReadable(acl)}
      `;
    case "relation":
      return sql`
        r.status = 'published'
        and ${acl.readFilter.readableSql("relation", acl.caller, "r")}
        and ${endpointReadable(acl, sql`r.subject_id`)}
        and ${endpointReadable(acl, sql`r.object_id`)}
      `;
    case "fact":
      return sql`
        f.status = 'published'
        and ${acl.readFilter.readableSql("fact", acl.caller, "f")}
        and ${endpointReadable(acl, sql`f.subject_id`)}
      `;
    case "event":
      return sql`
        ev.status = 'published'
        and ev.visibility = 'space'
        and ${endpointReadable(acl, sql`ev.subject_id`)}
      `;
  }
}

/** Authoritative table + alias per kind (scan/verify reads, no ACL). */
const KIND_TABLE: Record<GraphSearchKind, { table: string; alias: string; live: RawBuilder<unknown> }> = {
  entity: {
    table: "entities",
    alias: "e",
    live: sql`e.merged_into is null and e.status not in ('merged', 'deprecated', 'rejected')`,
  },
  relation: { table: "relations", alias: "r", live: sql`r.status = 'published'` },
  fact: { table: "facts", alias: "f", live: sql`f.status = 'published'` },
  event: { table: "events", alias: "ev", live: sql`ev.status = 'published'` },
};

/**
 * `graph_search_vectors` projection store plus the authoritative keyword /
 * evidence / scan surface (task 3.3). One vector row per (namespace, target,
 * embedding profile); upserts are monotonic in target_version, equal versions
 * refresh alias-only content changes.
 */
export class PostgresGraphSearchRepository implements GraphSearchRepository {
  constructor(private readonly db: Db) {}

  async available(): Promise<boolean> {
    // The table is only created when pgvector was installed at migration time.
    const result = await sql<{ available: boolean }>`
      select exists (
        select 1 from pg_extension where extname = 'vector'
      ) and to_regclass('graph_search_vectors') is not null as available
    `.execute(this.db);
    return result.rows[0]?.available === true;
  }

  async upsert(input: GraphVectorUpsert): Promise<void> {
    // One statement = one transaction; an older version can never overwrite
    // a newer projection, an equal version refreshes it (alias changes).
    await sql`
      insert into graph_search_vectors (
        org_id, namespace_id, target_type, target_id, target_public_id,
        target_version, content_hash, model_profile_id, embedding,
        status, indexed_at, updated_at
      ) values (
        ${input.orgId}, ${input.namespaceId}, ${input.targetType}, ${input.targetId},
        ${input.targetPublicId}, ${input.targetVersion}, ${input.contentHash},
        ${input.modelProfileId}, ${vectorOf(input.embedding)}::vector,
        'active', now(), now()
      )
      on conflict (namespace_id, target_type, target_id, model_profile_id) do update set
        target_public_id = excluded.target_public_id,
        target_version = excluded.target_version,
        content_hash = excluded.content_hash,
        embedding = excluded.embedding,
        status = 'active',
        indexed_at = now(),
        updated_at = now()
      where graph_search_vectors.target_version <= excluded.target_version
    `.execute(this.db);
  }

  async invalidate(target: GraphVectorTarget): Promise<void> {
    await sql`
      update graph_search_vectors set status = 'stale', updated_at = now()
      where org_id = ${target.orgId} and namespace_id = ${target.namespaceId}
        and target_type = ${target.targetType} and target_id = ${target.targetId}
    `.execute(this.db);
  }

  async remove(target: GraphVectorTarget): Promise<void> {
    await sql`
      delete from graph_search_vectors
      where org_id = ${target.orgId} and namespace_id = ${target.namespaceId}
        and target_type = ${target.targetType} and target_id = ${target.targetId}
    `.execute(this.db);
  }

  async nearest(query: GraphVectorNeighborQuery): Promise<GraphVectorHit[]> {
    // Live-target and ACL filters run before ranking/limit; version, hash and
    // as_of are re-verified by the service so stale hits degrade explicitly.
    const vector = vectorOf(query.embedding);
    const acl = { readFilter: query.readFilter, caller: query.caller };
    const joinAndFilter = this.vectorJoin(query.targetType, query.orgId, query.namespaceId, query.modelProfileId, acl);
    const rows = await sql<{
      target_id: string;
      target_public_id: string;
      target_version: number;
      content_hash: string;
      score: string;
    }>`
      select v.target_id, v.target_public_id, v.target_version, v.content_hash,
             1 - (v.embedding <=> ${vector}::vector) as score
      from graph_search_vectors v
      ${joinAndFilter}
      order by v.embedding <=> ${vector}::vector
      limit ${query.limit}
    `.execute(this.db);
    return rows.rows.map((row) => ({
      targetId: Number(row.target_id),
      targetPublicId: row.target_public_id,
      targetVersion: row.target_version,
      contentHash: row.content_hash,
      score: Number(row.score),
    }));
  }

  private vectorJoin(
    kind: GraphSearchKind,
    orgId: Id,
    namespaceId: Id,
    modelProfileId: Id,
    acl: ReadAcl,
  ): RawBuilder<unknown> {
    const join = {
      entity: sql`join entities e on e.id = v.target_id`,
      relation: sql`join relations r on r.id = v.target_id`,
      fact: sql`join facts f on f.id = v.target_id`,
      event: sql`join events ev on ev.id = v.target_id`,
    }[kind];
    return sql`
      ${join}
      where v.org_id = ${orgId} and v.namespace_id = ${namespaceId}
        and v.target_type = ${kind} and v.status = 'active'
        and v.model_profile_id = ${modelProfileId}
        and ${liveFilter(kind, acl)}
    `;
  }

  async keyword(query: GraphKeywordQuery): Promise<GraphKeywordHit[]> {
    if (query.kinds.length === 0) return [];
    const q = query.query;
    const lower = q.toLowerCase();
    const acl = { readFilter: query.readFilter, caller: query.caller };
    const parts = query.kinds.map((kind) => this.keywordPart(kind, query, q, lower, acl));
    const union = sql.join(parts, sql` union all `);
    // ACL/live/as_of filters live inside each branch, before sort/limit/offset.
    const rows = await sql<{ kind: GraphSearchKind; target_id: string; public_id: string; score: string }>`
      select hits.kind, hits.target_id, hits.public_id, hits.score
      from (${union}) hits
      order by hits.score desc,
        case hits.kind when 'entity' then 0 when 'relation' then 1 when 'fact' then 2 else 3 end,
        hits.public_id
      limit ${query.limit} offset ${query.offset}
    `.execute(this.db);
    return rows.rows.map((row) => ({
      kind: row.kind,
      targetId: Number(row.target_id),
      publicId: row.public_id,
      score: Number(row.score),
    }));
  }

  private keywordPart(
    kind: GraphSearchKind,
    query: GraphKeywordQuery,
    q: string,
    lower: string,
    acl: ReadAcl,
  ): RawBuilder<unknown> {
    const scope = (alias: string) =>
      sql`${sql.ref(`${alias}.org_id`)} = ${query.orgId} and ${sql.ref(`${alias}.namespace_id`)} = ${query.namespaceId}`;
    const match = (col: RawBuilder<unknown>) => sql`strpos(lower(${col}), ${lower}) > 0`;
    const sim = (col: RawBuilder<unknown>) => sql`similarity(${col}, ${q})`;
    switch (kind) {
      case "entity": {
        const aliasMatch = sql`
          exists (
            select 1 from entity_aliases a
            where a.entity_id = e.id and (${match(sql`a.alias`)} or ${match(sql`a.normalized_alias`)})
          )
        `;
        const aliasScore = sql`
          coalesce((
            select max(greatest(${sim(sql`a.alias`)}, ${sim(sql`a.normalized_alias`)}))
            from entity_aliases a where a.entity_id = e.id
          ), 0)
        `;
        return sql`
          select 'entity'::text as kind, e.id as target_id, e.public_id,
                 greatest(${sim(sql`e.canonical_name`)}, ${sim(sql`e.normalized_name`)}, ${aliasScore}) as score
          from entities e
          where ${scope("e")} and ${liveFilter("entity", acl)}
            and (${match(sql`e.canonical_name`)} or ${match(sql`e.normalized_name`)} or ${aliasMatch})
            ${query.asOf === undefined ? sql`` : sql`and e.created_at <= ${query.asOf}`}
        `;
      }
      case "relation":
        return sql`
          select 'relation'::text as kind, r.id as target_id, r.public_id,
                 greatest(${sim(sql`tr.name`)}, ${sim(sql`s.canonical_name`)}, ${sim(sql`o.canonical_name`)}) as score
          from relations r
          join entities s on s.id = r.subject_id
          join entities o on o.id = r.object_id
          join ontology_relations tr on tr.id = r.relation_type_id
          where ${scope("r")} and ${liveFilter("relation", acl)}
            and (${match(sql`tr.name`)} or ${match(sql`s.canonical_name`)} or ${match(sql`o.canonical_name`)})
            ${query.asOf === undefined ? sql`` : sql`and r.valid_from <= ${query.asOf} and (r.valid_to is null or ${query.asOf} < r.valid_to)`}
        `;
      case "fact":
        return sql`
          select 'fact'::text as kind, f.id as target_id, f.public_id,
                 greatest(${sim(sql`f.predicate`)}, ${sim(sql`f.object_value`)}, ${sim(sql`e.canonical_name`)}) as score
          from facts f
          join entities e on e.id = f.subject_id
          where ${scope("f")} and ${liveFilter("fact", acl)}
            and (${match(sql`f.predicate`)} or ${match(sql`f.object_value`)} or ${match(sql`e.canonical_name`)})
            ${query.asOf === undefined ? sql`` : sql`and f.valid_from <= ${query.asOf} and (f.valid_to is null or ${query.asOf} < f.valid_to)`}
        `;
      case "event":
        return sql`
          select 'event'::text as kind, ev.id as target_id, ev.public_id,
                 greatest(${sim(sql`ev.event_type`)}, ${sim(sql`e.canonical_name`)}) as score
          from events ev
          join entities e on e.id = ev.subject_id
          where ${scope("ev")} and ${liveFilter("event", acl)}
            and (${match(sql`ev.event_type`)} or ${match(sql`e.canonical_name`)})
            ${query.asOf === undefined ? sql`` : sql`and ev.occurred_at <= ${query.asOf}`}
        `;
    }
  }

  async evidenceForTargets(input: {
    orgId: Id;
    namespaceId: Id;
    targets: Array<{ type: GraphSearchKind; id: Id }>;
  } & ReadAcl): Promise<GraphEvidenceRow[]> {
    if (input.targets.length === 0) return [];
    const targetFilter = sql.join(
      input.targets.map((target) => sql`(el.target_type = ${target.type} and el.target_id = ${target.id})`),
      sql` or `,
    );
    // Evidence ACL is three independent checks: the evidence row itself, its
    // document anchor and (when present) its passage anchor. Target readability
    // implies none of them. Filters apply in WHERE, before the limit.
    // shortcut: fixed 200-row cap; paginate when evidence volumes exceed it.
    const result = await sql<{
      public_id: string;
      evidence_type: string;
      content: string;
      page: number | null;
      block_id: string;
      target_type: string;
      target_public_id: string;
    }>`
      select ev.public_id, ev.evidence_type, ev.content, ev.page, ev.block_id,
             el.target_type,
             case el.target_type
               when 'entity' then te.public_id
               when 'relation' then tr.public_id
               when 'fact' then tf.public_id
               when 'event' then tv.public_id
             end as target_public_id
      from evidence_links el
      join evidences ev on ev.id = el.evidence_id
      join documents e on e.id = ev.document_id
      left join passages r on r.id = ev.passage_id
      left join entities te on el.target_type = 'entity' and te.id = el.target_id
      left join relations tr on el.target_type = 'relation' and tr.id = el.target_id
      left join facts tf on el.target_type = 'fact' and tf.id = el.target_id
      left join events tv on el.target_type = 'event' and tv.id = el.target_id
      where ev.org_id = ${input.orgId}
        and ev.namespace_id = ${input.namespaceId}
        and ev.status = 'active'
        and exists (
          select 1 from evidences e
          where e.id = ev.id
            and ${input.readFilter.readableAnchorSql("evidence", input.caller, "e")}
        )
        and e.status = 'active'
        and ${input.readFilter.readableAnchorSql("document", input.caller, "e")}
        and (
          ev.passage_id is null
          or (r.status = 'active' and ${input.readFilter.readableAnchorSql("passage", input.caller, "r")})
        )
        and (${targetFilter})
      order by ev.id desc
      limit 200
    `.execute(this.db);
    return result.rows.map((row) => ({
      publicId: row.public_id,
      type: row.evidence_type,
      page: row.page,
      blockId: row.block_id === "" ? null : row.block_id,
      content: row.content,
      targetType: row.target_type as GraphSearchKind,
      targetPublicId: row.target_public_id,
    }));
  }

  async scanTargets(input: {
    orgId: Id;
    namespaceId: Id;
    kind: GraphSearchKind;
    afterId: Id;
    limit: number;
  }): Promise<GraphScanTarget[]> {
    const { table, alias, live } = KIND_TABLE[input.kind];
    const authoritative = sql`
      select ${sql.ref(`${alias}.id`)} as id from ${sql.ref(table)} ${sql.ref(alias)}
      where ${sql.ref(`${alias}.org_id`)} = ${input.orgId}
        and ${sql.ref(`${alias}.namespace_id`)} = ${input.namespaceId}
        and ${live}
    `;
    // Without pgvector there is no projection to reconcile against.
    const union = (await this.available())
      ? sql`
          ${authoritative}
          union
          select v.target_id as id from graph_search_vectors v
          where v.org_id = ${input.orgId} and v.namespace_id = ${input.namespaceId}
            and v.target_type = ${input.kind}
        `
      : authoritative;
    const rows = await sql<{ id: string }>`
      select ids.id from (${union}) ids
      where ids.id > ${input.afterId}
      order by ids.id
      limit ${input.limit}
    `.execute(this.db);
    return rows.rows.map((row) => ({ id: Number(row.id) }));
  }

  async vectorRowsFor(input: {
    orgId: Id;
    namespaceId: Id;
    kind: GraphSearchKind;
    targetIds: Id[];
  }): Promise<GraphVectorRow[]> {
    if (input.targetIds.length === 0 || !(await this.available())) return [];
    const rows = await sql<{
      target_id: string;
      target_version: number;
      content_hash: string;
      model_profile_id: string;
      status: string;
    }>`
      select target_id, target_version, content_hash, model_profile_id, status
      from graph_search_vectors
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and target_type = ${input.kind} and target_id = any(${input.targetIds}::bigint[])
    `.execute(this.db);
    return rows.rows.map((row) => ({
      targetId: Number(row.target_id),
      targetVersion: row.target_version,
      contentHash: row.content_hash,
      modelProfileId: Number(row.model_profile_id),
      status: row.status,
    }));
  }

  async listScopes(): Promise<Array<{ orgId: Id; namespaceId: Id }>> {
    const rows = await sql<{ org_id: string; namespace_id: string }>`
      select distinct org_id, namespace_id from (
        select org_id, namespace_id from entities
        union all select org_id, namespace_id from relations
        union all select org_id, namespace_id from facts
        union all select org_id, namespace_id from events
      ) scopes
      order by org_id, namespace_id
    `.execute(this.db);
    return rows.rows.map((row) => ({ orgId: Number(row.org_id), namespaceId: Number(row.namespace_id) }));
  }

  async vector(entityId: Id): Promise<number[] | undefined> {
    if (!(await this.available())) return undefined;
    const entity = await sql<{
      canonical_name: string;
      normalized_name: string;
      class_id: string;
      class_key: string | null;
      properties: Record<string, unknown>;
      version: number;
      status: string;
      merged_into: string | null;
    }>`
      select canonical_name, normalized_name, class_id, class_key, properties,
             version, status, merged_into
      from entities where id = ${entityId}
    `.execute(this.db);
    const row = entity.rows[0];
    if (row === undefined) return undefined;
    if (row.merged_into !== null || ["merged", "deprecated", "rejected"].includes(row.status)) {
      return undefined;
    }
    // Aliases cannot be hashed in SQL; verify the authoritative content here.
    const aliases = await sql<{ normalized_alias: string }>`
      select normalized_alias from entity_aliases where entity_id = ${entityId}
    `.execute(this.db);
    const hash = entityContentHash({
      canonicalName: row.canonical_name,
      normalizedName: row.normalized_name,
      classId: Number(row.class_id),
      classKey: row.class_key,
      properties: row.properties,
      aliases: aliases.rows.map((alias) => alias.normalized_alias),
    });
    const vectors = await sql<{ embedding: string }>`
      select embedding::text as embedding from graph_search_vectors
      where target_type = 'entity' and target_id = ${entityId}
        and status = 'active' and target_version = ${row.version} and content_hash = ${hash}
      order by model_profile_id
      limit 1
    `.execute(this.db);
    const vectorRow = vectors.rows[0];
    return vectorRow === undefined ? undefined : (JSON.parse(vectorRow.embedding) as number[]);
  }
}
