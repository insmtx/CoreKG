import { sql, type RawBuilder } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";

export interface GraphDirectoryEntry {
  id: Id;
  orgId: Id;
  namespaceId: Id;
  ontologyId: Id;
  status: string;
  /** Review separation config; absent on minimal adapters → curation defaults. */
  preventSelfReview?: boolean;
  requireReviewerRole?: "manager" | "owner";
}

/**
 * Minimal graph lookup for modules that must not import `semantic`
 * (extraction). The backend injects this adapter into them.
 */
export interface GraphDirectory {
  find(orgId: Id, publicId: string): Promise<GraphDirectoryEntry | undefined>;
  findById(id: Id): Promise<GraphDirectoryEntry | undefined>;
  findByNamespace(orgId: Id, namespaceId: Id): Promise<GraphDirectoryEntry | undefined>;
  /** @deprecated use findByNamespace */
  findBySpace(orgId: Id, namespaceId: Id): Promise<GraphDirectoryEntry | undefined>;
}

interface GraphRow {
  id: string;
  org_id: string;
  namespace_id: string;
  ontology_id: string;
  status: string;
  prevent_self_review: boolean;
  require_reviewer_role: string;
}

function toEntry(row: GraphRow): GraphDirectoryEntry {
  const namespaceId = Number(row.namespace_id);
  return {
    id: Number(row.id),
    orgId: Number(row.org_id),
    namespaceId: namespaceId,
    ontologyId: Number(row.ontology_id),
    status: row.status,
    preventSelfReview: row.prevent_self_review,
    requireReviewerRole: row.require_reviewer_role as "manager" | "owner",
  };
}

export function createGraphDirectory(db: Db): GraphDirectory {
  const query = async (where: RawBuilder<unknown>) => {
    const result = await sql<GraphRow>`
      select id, org_id, namespace_id as namespace_id,
             ontology_id, status, prevent_self_review, require_reviewer_role
      from knowledge_graphs
      where ${where}
    `.execute(db);
    const row = result.rows[0];
    return row === undefined ? undefined : toEntry(row);
  };
  const findByNamespace = (orgId: Id, namespaceId: Id) =>
    query(
      sql`org_id = ${orgId}
          and namespace_id = ${namespaceId}
          and status <> 'archived'`,
    );
  return {
    find: (orgId, publicId) =>
      query(sql`org_id = ${orgId} and public_id = ${publicId}`),
    findById: (id) => query(sql`id = ${id}`),
    findByNamespace,
    findBySpace: findByNamespace,
  };
}

export interface VocabularyProperty {
  name: string;
  type: string;
  required: boolean;
}

export interface VocabularyClass {
  id: Id;
  name: string;
  properties: VocabularyProperty[];
}

export interface VocabularyRelation {
  id: Id;
  name: string;
  subjectClassId: Id | null;
  objectClassId: Id | null;
}

export interface OntologyVocabulary {
  classes: VocabularyClass[];
  relations: VocabularyRelation[];
}

/** Prompt-side view of one ontology; no write path. */
export interface OntologyReader {
  read(ontologyId: Id): Promise<OntologyVocabulary>;
}

export function createOntologyReader(db: Db): OntologyReader {
  return {
    async read(ontologyId) {
      const classes = await sql<{
        id: string;
        name: string;
        prop_name: string | null;
        prop_type: string | null;
        prop_required: boolean | null;
      }>`
        select c.id, c.name, p.name as prop_name, p.type as prop_type, p.required as prop_required
        from ontology_classes c
        left join ontology_properties p on p.class_id = c.id
        where c.ontology_id = ${ontologyId}
        order by c.id, p.id
      `.execute(db);
      const byId = new Map<number, VocabularyClass>();
      for (const row of classes.rows) {
        const id = Number(row.id);
        const existing = byId.get(id) ?? { id, name: row.name, properties: [] };
        if (row.prop_name !== null) {
          existing.properties.push({
            name: row.prop_name,
            type: row.prop_type ?? "string",
            required: row.prop_required === true,
          });
        }
        byId.set(id, existing);
      }
      const relations = await sql<{
        id: string;
        name: string;
        subject_class_id: string | null;
        object_class_id: string | null;
      }>`
        select id, name, subject_class_id, object_class_id
        from ontology_relations
        where ontology_id = ${ontologyId}
        order by id
      `.execute(db);
      return {
        classes: [...byId.values()],
        relations: relations.rows.map((row) => ({
          id: Number(row.id),
          name: row.name,
          subjectClassId:
            row.subject_class_id === null ? null : Number(row.subject_class_id),
          objectClassId: row.object_class_id === null ? null : Number(row.object_class_id),
        })),
      };
    },
  };
}
