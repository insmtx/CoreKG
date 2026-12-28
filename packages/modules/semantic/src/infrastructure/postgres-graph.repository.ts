import { sql } from "kysely";
import { AppError, createId, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { GraphRepository, NewGraph } from "../application/graph-ports.js";
import type { GraphReviewerRole, GraphStatus, KnowledgeGraph } from "../domain/graph.js";

interface GraphRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  namespace_public_id: string;
  ontology_id: string;
  ontology_public_id: string;
  ontology_version: number;
  name: string;
  description: string;
  status: string;
  prevent_self_review: boolean;
  require_reviewer_role: string;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

const SELECT = sql`
  g.id, g.public_id, g.org_id, g.namespace_id as namespace_id,
  n.public_id as namespace_public_id,
  g.ontology_id, o.public_id as ontology_public_id, o.version as ontology_version,
  g.name, g.description, g.status, g.prevent_self_review, g.require_reviewer_role,
  g.created_by, g.created_at, g.updated_at
`;

const FROM = sql`
  from knowledge_graphs g
  join namespaces n on n.id = g.namespace_id
  join ontologies o on o.id = g.ontology_id
`;

function toGraph(row: GraphRow): KnowledgeGraph {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    namespacePublicId: row.namespace_public_id,
    ontologyId: Number(row.ontology_id),
    ontologyPublicId: row.ontology_public_id,
    ontologyVersion: row.ontology_version,
    name: row.name,
    description: row.description,
    status: row.status as GraphStatus,
    preventSelfReview: row.prevent_self_review,
    requireReviewerRole: row.require_reviewer_role as GraphReviewerRole,
    createdBy: row.created_by === null ? null : Number(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresGraphRepository implements GraphRepository {
  constructor(private readonly db: Db) {}

  async insert(input: NewGraph): Promise<KnowledgeGraph> {
    const result = await sql<GraphRow>`
      with inserted as (
        insert into knowledge_graphs (
          public_id, org_id, namespace_id, ontology_id, name, description, created_by
        )
        values (
          ${createId()}, ${input.orgId}, ${input.namespaceId},
          ${input.ontologyId}, ${input.name}, ${input.description}, ${input.createdBy}
        )
        on conflict (public_id) do nothing
        returning *
      )
      select ${SELECT} from inserted g
      join namespaces n on n.id = g.namespace_id
      join ontologies o on o.id = g.ontology_id
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) {
      throw new AppError("conflict", 409, "graph insert failed");
    }
    return toGraph(row);
  }

  async findByPublicId(orgId: Id, publicId: string): Promise<KnowledgeGraph | undefined> {
    const result = await sql<GraphRow>`
      select ${SELECT} ${FROM}
      where g.org_id = ${orgId} and g.public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toGraph(row);
  }

  async findByOrgName(orgId: Id, name: string): Promise<KnowledgeGraph | undefined> {
    const result = await sql<GraphRow>`
      select ${SELECT} ${FROM}
      where g.org_id = ${orgId} and g.name = ${name}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toGraph(row);
  }

  async findByNamespaceId(namespaceId: Id): Promise<KnowledgeGraph | undefined> {
    const result = await sql<GraphRow>`
      select ${SELECT} ${FROM}
      where g.namespace_id = ${namespaceId}
      limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toGraph(row);
  }

  async list(input: {
    orgId: Id;
    namespaceIds: Id[];
    cursor: string | undefined;
    limit: number;
  }): Promise<{ items: KnowledgeGraph[]; nextCursor: string | null }> {
    if (input.namespaceIds.length === 0) {
      return { items: [], nextCursor: null };
    }
    const cursorId = input.cursor === undefined ? undefined : Number(input.cursor);
    const result = await sql<GraphRow>`
      select ${SELECT} ${FROM}
      where g.org_id = ${input.orgId}
        and g.status <> 'archived'
        and g.namespace_id = any(${input.namespaceIds}::bigint[])
        ${cursorId === undefined ? sql`` : sql`and g.id < ${cursorId}`}
      order by g.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    const rows = result.rows.slice(0, input.limit).map(toGraph);
    const nextCursor =
      result.rows.length > input.limit && rows.length > 0
        ? String(rows[rows.length - 1]!.id)
        : null;
    return { items: rows, nextCursor };
  }

  async update(input: {
    orgId: Id;
    publicId: string;
    name: string | undefined;
    description: string | undefined;
    status: GraphStatus | undefined;
    preventSelfReview: boolean | undefined;
    requireReviewerRole: GraphReviewerRole | undefined;
  }): Promise<KnowledgeGraph | undefined> {
    const result = await sql<GraphRow>`
      with updated as (
        update knowledge_graphs
        set name = coalesce(${input.name ?? null}, name),
            description = coalesce(${input.description ?? null}, description),
            status = coalesce(${input.status ?? null}, status),
            prevent_self_review = coalesce(${input.preventSelfReview ?? null}, prevent_self_review),
            require_reviewer_role = coalesce(${input.requireReviewerRole ?? null}, require_reviewer_role),
            updated_at = now()
        where org_id = ${input.orgId} and public_id = ${input.publicId}
        returning *
      )
      select ${SELECT} from updated g
      join namespaces n on n.id = g.namespace_id
      join ontologies o on o.id = g.ontology_id
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toGraph(row);
  }
}
