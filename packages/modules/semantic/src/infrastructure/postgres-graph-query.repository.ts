import { sql, type RawBuilder, type Transaction } from "kysely";
import { AppError, PostgresOutboxWriter, withTransaction, type Database, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  GraphEvidenceView,
  GraphExploreRepository,
  GraphExportData,
  GraphExportInput,
  GraphPathInput,
  GraphPathRow,
  GraphQueryRepository,
  GraphReadAcl,
  GraphSubgraph,
  GraphSubgraphInput,
  NeighborInput,
  NodeListInput,
  PublishRecordView,
  RelationConflictPair,
  RelationListInput,
} from "../application/graph-query-ports.js";
import type { Page } from "../application/ports.js";
import type { Entity } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { Fact, FactValue } from "../domain/fact.js";
import type { KnowledgeEvent } from "../domain/event.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";
import { PostgresEovBindingRepository } from "./postgres-eov-binding.repository.js";
import { PostgresOntologyRepository } from "./postgres-ontology.repository.js";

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

export class PostgresGraphQueryRepository implements GraphQueryRepository, GraphExploreRepository {
  constructor(
    private readonly db: Db,
    /** Transaction-local statement_timeout for exploration/export reads (ms). */
    private readonly timeoutMs: number = 5000,
  ) {}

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

  // ---- Task 3.1 exploration (GraphExploreRepository) ----

  async paths(input: GraphPathInput): Promise<GraphPathRow[]> {
    return this.exploreTxn(async (trx) => {
      const nextNode = sql`case when r.subject_id = reach.id then r.object_id else r.subject_id end`;
      // ACL + status + validity run inside the recursion (joined next entity `e`)
      // so invisible intermediates are never reached; node-path AND edge-path
      // arrays prevent cycles.
      const reached = await sql<{ node_path: string[]; edge_path: string[] }>`
        with recursive reach(id, depth, node_path, edge_path, node_keys, edge_keys) as (
          select e.id, 0, array[e.id], array[]::bigint[], array[e.public_id::text], array[]::text[]
          from entities e
          where e.id = ${input.fromId}
            and e.org_id = ${input.orgId}
            and e.namespace_id = ${input.namespaceId}
            and e.status in ('active', 'published')
            and e.merged_into is null
            and ${entityReadable(input)}
          union all
          select
            e.id,
            reach.depth + 1,
            reach.node_path || e.id,
            reach.edge_path || r.id,
            reach.node_keys || e.public_id,
            reach.edge_keys || r.public_id
          from reach
          join relations r on (
            (${input.direction} <> 'in' and r.subject_id = reach.id) or
            (${input.direction} <> 'out' and r.object_id = reach.id)
          )
          join entities e on e.id = ${nextNode}
          where reach.depth < ${input.maxDepth}
            and not (e.id = any(reach.node_path))
            and not (r.id = any(reach.edge_path))
            and r.org_id = ${input.orgId}
            and r.namespace_id = ${input.namespaceId}
            and r.status = 'published'
            and ${relationReadable(input)}
            and e.org_id = ${input.orgId}
            and e.namespace_id = ${input.namespaceId}
            and e.status in ('active', 'published')
            and e.merged_into is null
            and ${entityReadable(input)}
            ${validity(input.asOf)}
            ${input.edgeTypeId === null ? sql`` : sql`and r.relation_type_id = ${input.edgeTypeId}`}
        )
        select node_path, edge_path from reach
        where id = ${input.toId}
        order by depth, node_keys, edge_keys
        limit ${input.limit + 1}
      `.execute(trx);
      if (reached.rows.length === 0) return [];

      const nodeIds = [...new Set(reached.rows.flatMap((row) => row.node_path.map(Number)))];
      const edgeIds = [...new Set(reached.rows.flatMap((row) => row.edge_path.map(Number)))];
      // Ids were already authorized inside the CTE; materialize them in one snapshot.
      const nodeRows = await sql<EntityRow>`
        select ${ENTITY_SELECT} ${ENTITY_FROM}
        where e.org_id = ${input.orgId}
          and e.namespace_id = ${input.namespaceId}
          and e.status in ('active', 'published')
          and e.merged_into is null
          and e.id = any(${nodeIds}::bigint[])
      `.execute(trx);
      const nodesById = new Map(nodeRows.rows.map((row) => {
        const entity = toEntity(row);
        return [entity.id, entity] as const;
      }));
      const edgesById = new Map<number, Relation>();
      if (edgeIds.length > 0) {
        const edgeRows = await sql<RelationRow>`
          select ${RELATION_SELECT} ${RELATION_FROM}
          where r.org_id = ${input.orgId}
            and r.namespace_id = ${input.namespaceId}
            and r.status = 'published'
            and r.id = any(${edgeIds}::bigint[])
        `.execute(trx);
        for (const row of edgeRows.rows) {
          const relation = toRelation(row);
          edgesById.set(relation.id, relation);
        }
      }
      return reached.rows.map((row) => ({
        nodes: row.node_path
          .map((id) => nodesById.get(Number(id)))
          .filter((node): node is Entity => node !== undefined),
        edges: row.edge_path
          .map((id) => edgesById.get(Number(id)))
          .filter((edge): edge is Relation => edge !== undefined),
      }));
    });
  }

  async subgraph(input: GraphSubgraphInput): Promise<GraphSubgraph> {
    return this.exploreTxn(async (trx) => {
      const nextNode = sql`case when r.subject_id = reach.id then r.object_id else r.subject_id end`;
      const tagFilter =
        input.tagIds === undefined || input.tagIds.length === 0
          ? sql``
          : sql`and e.class_id = any(${input.tagIds}::bigint[])`;
      // tag_ids restricts traversal AND returned nodes: non-matching nodes are
      // never seeded, reached or passed through (joined next entity `e`).
      const reached = await sql<{ id: string }>`
        with recursive reach(id, depth, path) as (
          select e.id, 0, array[e.id]
          from entities e
          where e.id = any(${input.startIds}::bigint[])
            and e.org_id = ${input.orgId}
            and e.namespace_id = ${input.namespaceId}
            and e.status in ('active', 'published')
            and e.merged_into is null
            and ${entityReadable(input)}
            ${tagFilter}
          union all
          select e.id, reach.depth + 1, reach.path || e.id
          from reach
          join relations r on (
            (${input.direction} <> 'in' and r.subject_id = reach.id) or
            (${input.direction} <> 'out' and r.object_id = reach.id)
          )
          join entities e on e.id = ${nextNode}
          where reach.depth < ${input.depth}
            and not (e.id = any(reach.path))
            and r.org_id = ${input.orgId}
            and r.namespace_id = ${input.namespaceId}
            and r.status = 'published'
            and ${relationReadable(input)}
            and e.org_id = ${input.orgId}
            and e.namespace_id = ${input.namespaceId}
            and e.status in ('active', 'published')
            and e.merged_into is null
            and ${entityReadable(input)}
            ${tagFilter}
            ${validity(input.asOf)}
            ${input.edgeTypeId === null ? sql`` : sql`and r.relation_type_id = ${input.edgeTypeId}`}
        )
        select reach.id
        from reach
        join entities e on e.id = reach.id
        group by reach.id, e.public_id
        order by min(reach.depth), e.public_id
        limit ${input.limit + 1}
      `.execute(trx);
      const ids = reached.rows.map((row) => Number(row.id));
      if (ids.length === 0) return { nodes: [], edges: [] };

      const nodeRows = await sql<EntityRow>`
        select ${ENTITY_SELECT} ${ENTITY_FROM}
        where e.org_id = ${input.orgId}
          and e.namespace_id = ${input.namespaceId}
          and e.status in ('active', 'published')
          and e.merged_into is null
          and e.id = any(${ids}::bigint[])
      `.execute(trx);
      const nodesById = new Map(nodeRows.rows.map((row) => {
        const entity = toEntity(row);
        return [entity.id, entity] as const;
      }));
      const nodes = ids
        .map((id) => nodesById.get(id))
        .filter((node): node is Entity => node !== undefined);
      const edgeRows = await sql<RelationRow>`
        select ${RELATION_SELECT} ${RELATION_FROM}
        where r.org_id = ${input.orgId}
          and r.namespace_id = ${input.namespaceId}
          and r.status = 'published'
          and ${relationReadable(input)}
          and ${endpointReadable(input, sql`r.subject_id`)}
          and ${endpointReadable(input, sql`r.object_id`)}
          and r.subject_id = any(${ids}::bigint[])
          and r.object_id = any(${ids}::bigint[])
          ${validity(input.asOf)}
          ${input.edgeTypeId === null ? sql`` : sql`and r.relation_type_id = ${input.edgeTypeId}`}
        order by r.public_id
      `.execute(trx);
      return { nodes, edges: edgeRows.rows.map(toRelation) };
    });
  }

  async export(input: GraphExportInput): Promise<GraphExportData> {
    return this.exploreTxn(async (trx) => {
      const { graph } = input;
      const entityRows = await sql<EntityRow>`
        select ${ENTITY_SELECT} ${ENTITY_FROM}
        where e.org_id = ${input.orgId}
          and e.namespace_id = ${input.namespaceId}
          and e.status in ('active', 'published')
          and e.merged_into is null
          and ${entityReadable(input)}
        order by e.public_id
      `.execute(trx);
      const entities = entityRows.rows.map(toEntity);
      const entityIds = entities.map((entity) => entity.id);
      const aliasesByEntity = new Map<number, string[]>();
      if (entityIds.length > 0) {
        const aliasRows = await sql<{ entity_id: string; alias: string }>`
          select entity_id, alias from entity_aliases
          where entity_id = any(${entityIds}::bigint[])
          order by alias
        `.execute(trx);
        for (const row of aliasRows.rows) {
          const entityId = Number(row.entity_id);
          const list = aliasesByEntity.get(entityId) ?? [];
          list.push(row.alias);
          aliasesByEntity.set(entityId, list);
        }
      }

      const relationRows = await sql<RelationRow & { relation_key: string | null }>`
        select ${RELATION_SELECT}, r.relation_key ${RELATION_FROM}
        where r.org_id = ${input.orgId}
          and r.namespace_id = ${input.namespaceId}
          and r.status = 'published'
          and ${relationReadable(input)}
          and ${endpointReadable(input, sql`r.subject_id`)}
          and ${endpointReadable(input, sql`r.object_id`)}
        order by r.public_id
      `.execute(trx);

      const factRows = await sql<ExportFactRow>`
        select f.id, f.public_id, f.org_id, f.namespace_id, f.subject_id,
               e.public_id as subject_public_id, f.predicate,
               f.effective_ontology_version_id, f.property_key, f.property_id,
               f.valid_from, f.valid_to, f.recorded_at, f.visibility, f.status,
               f.version, f.confidence,
               v.value_type, v.text_value, v.number_value, v.time_value, v.bool_value
        from facts f
        join fact_values v on v.fact_id = f.id
        join entities e on e.id = f.subject_id
        where f.org_id = ${input.orgId}
          and f.namespace_id = ${input.namespaceId}
          and f.status = 'published'
          and ${factReadable(input)}
          and e.status in ('active', 'published')
          and e.merged_into is null
          and ${entityReadable(input)}
        order by f.public_id
      `.execute(trx);

      // Events carry no ACL of their own: space-visible + readable subject entity.
      const eventRows = await sql<ExportEventRow>`
        select ev.id, ev.public_id, ev.org_id, ev.namespace_id, ev.event_type,
               ev.subject_id, e.public_id as subject_public_id,
               ev.effective_ontology_version_id, ev.occurred_at, ev.recorded_at,
               ev.properties, ev.confidence, ev.visibility, ev.status, ev.version
        from events ev
        join entities e on e.id = ev.subject_id
        where ev.org_id = ${input.orgId}
          and ev.namespace_id = ${input.namespaceId}
          and ev.status = 'published'
          and ev.visibility = 'space'
          and e.status in ('active', 'published')
          and e.merged_into is null
          and ${entityReadable(input)}
        order by ev.public_id
      `.execute(trx);

      const ontologies = new PostgresOntologyRepository(trx);
      const [classes, properties, edges] = await Promise.all([
        ontologies.listClasses(graph.ontologyId),
        ontologies.listProperties(graph.ontologyId),
        ontologies.listRelations(graph.ontologyId),
      ]);
      const localTags = classes.map((tag) => ({
        tag,
        properties: properties.filter((property) => property.classId === tag.id),
      }));

      const binding = new PostgresEovBindingRepository(trx, new PostgresOutboxWriter());
      const view = await binding.graphView({
        id: graph.id,
        publicId: graph.publicId,
        orgId: graph.orgId,
        namespaceId: graph.namespaceId,
        ontologyId: graph.ontologyId,
      });
      const layerOrder: Record<string, number> = { platform: 0, industry: 1, customer: 2 };
      const inheritedRefs = (view?.members ?? [])
        .filter((member) => member.ontologyPublicId !== graph.ontologyPublicId)
        .sort(
          (a, b) =>
            (layerOrder[a.layer] ?? 3) - (layerOrder[b.layer] ?? 3) ||
            a.ontologyPublicId.localeCompare(b.ontologyPublicId) ||
            a.version - b.version,
        );

      return {
        graph,
        entities: entities.map((entity) => ({
          entity,
          aliases: aliasesByEntity.get(entity.id) ?? [],
        })),
        relations: relationRows.rows.map((row) => ({
          relation: toRelation(row),
          typeKey: row.relation_key,
        })),
        facts: factRows.rows.map(exportToFact),
        events: eventRows.rows.map(exportToEvent),
        localTags,
        localEdges: edges,
        inheritedRefs,
      };
    });
  }

  /**
   * One transaction-local statement_timeout inside a repeatable-read read-only
   * snapshot, so CTE reachability and follow-up materialization see the same
   * rows even under concurrent visibility/status writes.
   */
  private async exploreTxn<T>(fn: (trx: Transaction<Database>) => Promise<T>): Promise<T> {
    try {
      return await withTransaction(this.db, async (trx) => {
        await sql`set transaction isolation level repeatable read, read only`.execute(trx);
        await sql`set local statement_timeout = ${sql.raw(String(this.timeoutMs))}`.execute(trx);
        return fn(trx);
      });
    } catch (error) {
      throw mapExploreError(error);
    }
  }
}

const factReadable = (acl: GraphReadAcl): RawBuilder<boolean> =>
  acl.readFilter.readableSql("fact", acl.caller, "f");

/** PG cancels a statement at statement_timeout with SQLSTATE 57014. */
function mapExploreError(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const code =
    typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === "57014") {
    return new AppError("query_timeout", 504, "graph query timed out");
  }
  return error;
}

interface ExportFactRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  subject_id: string;
  subject_public_id: string;
  predicate: string;
  effective_ontology_version_id: string | null;
  property_key: string | null;
  property_id: string | null;
  valid_from: Date;
  valid_to: Date | null;
  recorded_at: Date;
  visibility: string;
  status: string;
  version: number;
  confidence: string | null;
  value_type: string;
  text_value: string | null;
  number_value: string | null;
  time_value: Date | null;
  bool_value: boolean | null;
}

function exportToFact(row: ExportFactRow): Fact {
  let value: FactValue;
  switch (row.value_type) {
    case "string":
      value = { type: "string", value: row.text_value ?? "" };
      break;
    case "number":
      value = { type: "number", value: Number(row.number_value ?? 0) };
      break;
    case "time":
      value = { type: "time", value: row.time_value ?? new Date(0) };
      break;
    default:
      value = { type: "bool", value: row.bool_value === true };
      break;
  }
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    subjectId: Number(row.subject_id),
    subjectPublicId: row.subject_public_id,
    predicate: row.predicate,
    effectiveOntologyVersionId:
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id),
    propertyKey: row.property_key,
    propertyId: row.property_id === null ? null : Number(row.property_id),
    value,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    recordedAt: row.recorded_at,
    visibility: row.visibility as Visibility,
    status: row.status as KnowledgeStatus,
    version: row.version,
    confidence: row.confidence === null ? null : Number(row.confidence),
  };
}

interface ExportEventRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  event_type: string;
  subject_id: string;
  subject_public_id: string;
  effective_ontology_version_id: string | null;
  occurred_at: Date;
  recorded_at: Date;
  properties: Record<string, unknown>;
  confidence: string | null;
  visibility: string;
  status: string;
  version: number;
}

function exportToEvent(row: ExportEventRow): KnowledgeEvent {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    eventType: row.event_type,
    subjectId: Number(row.subject_id),
    subjectPublicId: row.subject_public_id,
    effectiveOntologyVersionId:
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id),
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
    properties: row.properties,
    confidence: row.confidence === null ? null : Number(row.confidence),
    visibility: row.visibility as Visibility,
    status: row.status as KnowledgeStatus,
    version: row.version,
  };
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
