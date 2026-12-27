import { sql, type RawBuilder } from "kysely";
import { AppError, withTransaction, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  GraphEvidenceView,
  GraphQueryRepository,
  GraphReadAcl,
  GraphSubgraph,
  NeighborInput,
  NodeListInput,
  PublishRecordView,
  RelationConflictPair,
  RelationListInput,
} from "../application/graph-query-ports.js";
import type { Page } from "../application/ports.js";
import type { Entity } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";

const entityReadable = (acl: GraphReadAcl): RawBuilder<boolean> =>
  acl.readFilter.readableSql("entity", acl.caller, "e");
const relationReadable = (acl: GraphReadAcl): RawBuilder<boolean> =>
  acl.readFilter.readableSql("relation", acl.caller, "r");

/** Endpoint readability via an EXISTS over the allowed `e` alias (endpoints are s/o here). */
const endpointReadable = (acl: GraphReadAcl, idRef: RawBuilder<unknown>): RawBuilder<boolean> => sql`
  exists (
    select 1 from entities e
    where e.id = ${idRef}
      and e.status in ('active', 'published')
      and e.merged_into is null
      and ${entityReadable(acl)}
  )
`;

interface EntityRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  class_id: string;
  class_key: string;
  class_name: string;
  canonical_name: string;
  normalized_name: string;
  properties: Record<string, unknown>;
  visibility: string;
  merged_into: string | null;
  merged_into_public_id: string | null;
  version: number;
  status: string;
  confidence: string | null;
}

interface RelationRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  subject_id: string;
  subject_public_id: string;
  relation_type_id: string;
  relation_type_name: string;
  object_id: string;
  object_public_id: string;
  properties: Record<string, unknown>;
  valid_from: Date;
  valid_to: Date | null;
  visibility: string;
  version: number;
  status: string;
}

interface EvidenceRow {
  public_id: string;
  content: string;
  page: number | null;
  document_public_id: string | null;
  passage_public_id: string | null;
  target_type: string;
  target_public_id: string;
}

const ENTITY_SELECT = sql`
  e.id, e.public_id, e.org_id, e.namespace_id as namespace_id,
  e.class_id, coalesce(e.class_key, lower(c.name)) as class_key, c.name as class_name,
  e.canonical_name, e.normalized_name, e.properties, e.visibility, e.merged_into,
  m.public_id as merged_into_public_id, e.version, e.status, e.confidence
`;

const ENTITY_FROM = sql`
  from entities e
  join ontology_classes c on c.id = e.class_id
  left join entities m on m.id = e.merged_into
`;

const RELATION_SELECT = sql`
  r.id, r.public_id, r.org_id, r.namespace_id as namespace_id,
  r.subject_id,
  s.public_id as subject_public_id,
  r.relation_type_id, tr.name as relation_type_name,
  r.object_id, o.public_id as object_public_id,
  r.properties, r.valid_from, r.valid_to, r.visibility, r.version, r.status
`;

const RELATION_FROM = sql`
  from relations r
  join entities s on s.id = r.subject_id
  join entities o on o.id = r.object_id
  join ontology_relations tr on tr.id = r.relation_type_id
`;

function toEntity(row: EntityRow): Entity {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    classId: Number(row.class_id),
    classKey: row.class_key,
    className: row.class_name,
    canonicalName: row.canonical_name,
    normalizedName: row.normalized_name,
    properties: row.properties,
    visibility: row.visibility as Visibility,
    mergedInto: row.merged_into === null ? null : Number(row.merged_into),
    mergedIntoPublicId: row.merged_into_public_id,
    version: row.version,
    status: row.status as KnowledgeStatus,
    confidence: row.confidence === null ? null : Number(row.confidence),
  };
}

function toRelation(row: RelationRow): Relation {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    subjectId: Number(row.subject_id),
    subjectPublicId: row.subject_public_id,
    relationTypeId: Number(row.relation_type_id),
    relationTypeName: row.relation_type_name,
    objectId: Number(row.object_id),
    objectPublicId: row.object_public_id,
    properties: row.properties,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    visibility: row.visibility as Visibility,
    version: row.version,
    status: row.status as KnowledgeStatus,
  };
}

export class PostgresGraphQueryRepository implements GraphQueryRepository {
  constructor(private readonly db: Db) {}

  async listNodes(input: NodeListInput): Promise<Page<Entity>> {
    const cursorId = input.cursor === undefined ? undefined : Number(input.cursor);
    const result = await sql<EntityRow>`
      select ${ENTITY_SELECT} ${ENTITY_FROM}
      where e.org_id = ${input.orgId}
        and e.namespace_id = ${input.namespaceId}
        and e.status in ('active', 'published')
        and e.merged_into is null
        and ${entityReadable(input)}
        ${input.tagIds === undefined || input.tagIds.length === 0 ? sql`` : sql`and e.class_id = any(${input.tagIds}::bigint[])`}
        -- shortcut: as_of filters created_at (entities have no revision history yet); upgrade when entity revisions land.
        ${input.asOf === undefined ? sql`` : sql`and e.created_at <= ${input.asOf}`}
        ${input.q === undefined ? sql`` : sql`and e.canonical_name ilike ${`%${input.q}%`}`}
        ${cursorId === undefined ? sql`` : sql`and e.id < ${cursorId}`}
      order by e.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    return page(result.rows.map(toEntity), input.limit);
  }

  async findNode(
    orgId: Id,
    namespaceId: Id,
    publicId: string,
    acl: GraphReadAcl,
  ): Promise<Entity | undefined> {
    const result = await sql<EntityRow>`
      select ${ENTITY_SELECT} ${ENTITY_FROM}
      where e.org_id = ${orgId}
        and e.namespace_id = ${namespaceId}
        and e.public_id = ${publicId}
        and e.status in ('active', 'published')
        and e.merged_into is null
        and ${entityReadable(acl)}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toEntity(row);
  }

  async listRelations(input: RelationListInput): Promise<Page<Relation>> {
    const cursorId = input.cursor === undefined ? undefined : Number(input.cursor);
    const q = input.q === undefined ? undefined : `%${input.q}%`;
    const result = await sql<RelationRow>`
      select ${RELATION_SELECT} ${RELATION_FROM}
      where r.org_id = ${input.orgId}
        and r.namespace_id = ${input.namespaceId}
        and r.status = 'published'
        and s.status in ('active', 'published')
        and o.status in ('active', 'published')
        and ${relationReadable(input)}
        and ${endpointReadable(input, sql`r.subject_id`)}
        and ${endpointReadable(input, sql`r.object_id`)}
        ${input.subject === undefined ? sql`` : sql`and s.public_id = ${input.subject}`}
        ${input.object === undefined ? sql`` : sql`and o.public_id = ${input.object}`}
        ${input.typeId === undefined ? sql`` : sql`and r.relation_type_id = ${input.typeId}`}
        ${
          q === undefined
            ? sql``
            : sql`and (s.canonical_name ilike ${q} or o.canonical_name ilike ${q} or tr.name ilike ${q})`
        }
        ${cursorId === undefined ? sql`` : sql`and r.id < ${cursorId}`}
      order by r.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    return page(result.rows.map(toRelation), input.limit);
  }

  async relationsForNode(
    input: {
      orgId: Id;
      namespaceId: Id;
      entityId: Id;
      asOf: Date | null;
    } & GraphReadAcl,
  ): Promise<{ outgoing: Relation[]; incoming: Relation[] }> {
    const result = await sql<RelationRow>`
      select ${RELATION_SELECT} ${RELATION_FROM}
      where r.org_id = ${input.orgId}
        and r.namespace_id = ${input.namespaceId}
        and r.status = 'published'
        and s.status in ('active', 'published')
        and o.status in ('active', 'published')
        and ${relationReadable(input)}
        and ${endpointReadable(input, sql`r.subject_id`)}
        and ${endpointReadable(input, sql`r.object_id`)}
        and (r.subject_id = ${input.entityId} or r.object_id = ${input.entityId})
        ${validity(input.asOf)}
      order by r.id desc
    `.execute(this.db);
    const outgoing: Relation[] = [];
    const incoming: Relation[] = [];
    for (const row of result.rows) {
      const relation = toRelation(row);
      (relation.subjectId === input.entityId ? outgoing : incoming).push(relation);
    }
    return { outgoing, incoming };
  }

  async neighbors(input: NeighborInput): Promise<GraphSubgraph> {
    return withTransaction(this.db, async (trx) => {
      await sql`set local statement_timeout = '5s'`.execute(trx);
      const nextNode = sql`case when r.subject_id = reach.id then r.object_id else r.subject_id end`;
      // Path array prevents cycles; relation + target-entity ACL filters run inside
      // the recursion so invisible intermediates are never reached or counted.
      const reach = await sql<{ id: string }>`
        with recursive reach(id, depth, path) as (
          select ${input.nodeId}::bigint, 0, array[${input.nodeId}::bigint]
          union
          select
            ${nextNode},
            reach.depth + 1,
            reach.path || ${nextNode}
          from reach
          join relations r on (
            (${input.direction} <> 'in' and r.subject_id = reach.id) or
            (${input.direction} <> 'out' and r.object_id = reach.id)
          )
          where reach.depth < ${input.depth}
            and not (${nextNode} = any(reach.path))
            and r.org_id = ${input.orgId}
            and r.namespace_id = ${input.namespaceId}
            and r.status = 'published'
            and ${relationReadable(input)}
            and exists (
              select 1 from entities e
              where e.id = ${nextNode}
                and e.org_id = ${input.orgId}
                and e.namespace_id = ${input.namespaceId}
                and e.status in ('active', 'published')
                and e.merged_into is null
                and ${entityReadable(input)}
            )
            ${validity(input.asOf)}
            ${input.edgeTypeId === null ? sql`` : sql`and r.relation_type_id = ${input.edgeTypeId}`}
        )
        select distinct id from reach
      `.execute(trx);

      const ids = reach.rows.map((row) => Number(row.id));
      if (ids.length === 0) {
        return { nodes: [], edges: [] };
      }
      if (ids.length > input.limit) {
        throw new AppError(
          "invalid_argument",
          400,
          `traversal reached more than ${input.limit} nodes; lower depth or raise limit`,
        );
      }

      const nodes = await sql<EntityRow>`
        select ${ENTITY_SELECT} ${ENTITY_FROM}
        where e.org_id = ${input.orgId}
          and e.namespace_id = ${input.namespaceId}
          and e.status in ('active', 'published')
          and e.merged_into is null
          and ${entityReadable(input)}
          and e.id = any(${ids}::bigint[])
      `.execute(trx);

      const edges = await sql<RelationRow>`
        select ${RELATION_SELECT} ${RELATION_FROM}
        where r.org_id = ${input.orgId}
          and r.namespace_id = ${input.namespaceId}
          and r.status = 'published'
          and s.status in ('active', 'published')
          and o.status in ('active', 'published')
          and ${relationReadable(input)}
          and ${endpointReadable(input, sql`r.subject_id`)}
          and ${endpointReadable(input, sql`r.object_id`)}
          and r.subject_id = any(${ids}::bigint[])
          and r.object_id = any(${ids}::bigint[])
          ${validity(input.asOf)}
          ${input.edgeTypeId === null ? sql`` : sql`and r.relation_type_id = ${input.edgeTypeId}`}
      `.execute(trx);

      return { nodes: nodes.rows.map(toEntity), edges: edges.rows.map(toRelation) };
    });
  }

  async evidenceFor(
    input: {
      orgId: Id;
      namespaceId: Id;
      targets: Array<{ type: "entity" | "relation" | "fact" | "event"; id: Id }>;
    } & GraphReadAcl,
  ): Promise<GraphEvidenceView[]> {
    if (input.targets.length === 0) {
      return [];
    }
    const targetFilter = sql.join(
      input.targets.map(
        (target) => sql`(el.target_type = ${target.type} and el.target_id = ${target.id})`,
      ),
      sql` or `,
    );
    // Evidence ACL is three independent checks: the evidence row itself, its
    // document anchor and (when present) its passage anchor. Entity readability
    // implies none of them. Filters apply in WHERE, before the limit.
    // shortcut: fixed 200-row cap; paginate when evidence volumes exceed it.
    const result = await sql<EvidenceRow>`
      select ev.public_id, ev.content, ev.page,
             e.public_id as document_public_id, r.public_id as passage_public_id,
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
      content: row.content,
      page: row.page,
      documentPublicId: row.document_public_id,
      passagePublicId: row.passage_public_id,
      targetType: row.target_type as GraphEvidenceView["targetType"],
      targetPublicId: row.target_public_id,
    }));
  }

  async relationConflicts(
    input: {
      orgId: Id;
      namespaceId: Id;
      subjectId: Id | undefined;
      limit: number;
    } & GraphReadAcl,
  ): Promise<RelationConflictPair[]> {
    // Both sides must be readable; the filter only accepts the `r` alias, so
    // each side is checked through an EXISTS subquery.
    const readableId = (idRef: RawBuilder<unknown>) => sql`
      exists (
        select 1 from relations r
        where r.id = ${idRef}
          and r.status = 'published'
          and ${relationReadable(input)}
      )
    `;
    const pairs = await sql<{ first_id: string; second_id: string }>`
      select r1.id as first_id, r2.id as second_id
      from relations r1
      join relations r2
        on r2.org_id = r1.org_id
       and r2.namespace_id = r1.namespace_id
       and r2.subject_id = r1.subject_id
       and r2.object_id = r1.object_id
       and r2.relation_type_id = r1.relation_type_id
       and r2.id > r1.id
       and r2.status = 'published'
       -- Half-open [from, to) overlap; sequential validity is not a conflict.
       and r1.valid_from < coalesce(r2.valid_to, 'infinity'::timestamptz)
       and r2.valid_from < coalesce(r1.valid_to, 'infinity'::timestamptz)
      where r1.org_id = ${input.orgId}
        and r1.namespace_id = ${input.namespaceId}
        and r1.status = 'published'
        and ${readableId(sql`r1.id`)}
        and ${readableId(sql`r2.id`)}
        and ${endpointReadable(input, sql`r1.subject_id`)}
        and ${endpointReadable(input, sql`r1.object_id`)}
        ${input.subjectId === undefined ? sql`` : sql`and r1.subject_id = ${input.subjectId}`}
      order by r1.id, r2.id
      limit ${input.limit}
    `.execute(this.db);
    if (pairs.rows.length === 0) return [];
    const ids = new Set<number>();
    for (const pair of pairs.rows) {
      ids.add(Number(pair.first_id));
      ids.add(Number(pair.second_id));
    }
    const result = await sql<RelationRow>`
      select ${RELATION_SELECT} ${RELATION_FROM}
      where r.org_id = ${input.orgId}
        and r.namespace_id = ${input.namespaceId}
        and r.status = 'published'
        and ${relationReadable(input)}
        and ${endpointReadable(input, sql`r.subject_id`)}
        and ${endpointReadable(input, sql`r.object_id`)}
        and r.id = any(${[...ids]}::bigint[])
    `.execute(this.db);
    const byId = new Map(result.rows.map((row) => {
      const relation = toRelation(row);
      return [relation.id, relation] as const;
    }));
    const conflicts: RelationConflictPair[] = [];
    for (const pair of pairs.rows) {
      const a = byId.get(Number(pair.first_id));
      const b = byId.get(Number(pair.second_id));
      if (a !== undefined && b !== undefined) conflicts.push({ a, b });
    }
    return conflicts;
  }

  async publishRecordsFor(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: "entity" | "relation" | "fact" | "event";
    targetIds: Id[];
  }): Promise<PublishRecordView[]> {
    if (input.targetIds.length === 0) return [];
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
        and pr.target_id = any(${input.targetIds}::bigint[])
      order by pr.id desc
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
}

function validity(asOf: Date | null) {
  if (asOf === null) {
    return sql``;
  }
  return sql`and r.valid_from <= ${asOf} and (r.valid_to is null or r.valid_to > ${asOf})`;
}

function page<T extends { id: number }>(rows: T[], limit: number): Page<T> {
  const items = rows.slice(0, limit);
  const nextCursor =
    rows.length > limit && items.length > 0 ? String(items[items.length - 1]!.id) : null;
  return { items, nextCursor };
}
