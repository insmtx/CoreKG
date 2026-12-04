import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  OntologyClassRecord,
  OntologyPropertyRecord,
  OntologyRelationRecord,
  OntologyRepository,
  OntologySummary,
} from "../application/ports.js";

type Layer = "platform" | "industry" | "customer";

interface ClassRow {
  id: string;
  ontology_id: string;
  parent_id: string | null;
  name: string;
  layer: Layer;
  version: number;
}

interface RelationRow {
  id: string;
  ontology_id: string;
  name: string;
  subject_class_id: string | null;
  object_class_id: string | null;
  layer: Layer;
  version: number;
}

interface PropertyRow {
  class_id: string;
  name: string;
  type: OntologyPropertyRecord["type"];
  required: boolean;
}

interface SummaryRow {
  public_id: string;
  layer: Layer;
  name: string;
  version: number;
  class_count: number;
  relation_count: number;
}

function toClass(row: ClassRow): OntologyClassRecord {
  return {
    id: Number(row.id),
    ontologyId: Number(row.ontology_id),
    parentId: row.parent_id === null ? null : Number(row.parent_id),
    name: row.name,
    layer: row.layer,
    version: row.version,
  };
}

function toRelation(row: RelationRow): OntologyRelationRecord {
  return {
    id: Number(row.id),
    ontologyId: Number(row.ontology_id),
    name: row.name,
    subjectClassId: row.subject_class_id === null ? null : Number(row.subject_class_id),
    objectClassId: row.object_class_id === null ? null : Number(row.object_class_id),
    layer: row.layer,
    version: row.version,
  };
}

export class PostgresOntologyRepository implements OntologyRepository {
  constructor(private readonly db: Db) {}

  async findClass(orgId: Id, name: string): Promise<OntologyClassRecord | undefined> {
    const result = await sql<ClassRow>`
      select c.id, c.ontology_id, c.parent_id, c.name, o.layer, o.version
      from ontology_classes c
      join ontologies o on o.id = c.ontology_id
      where c.name = ${name}
        and o.status = 'active'
        and (o.layer in ('platform', 'industry') or (o.layer = 'customer' and o.org_id = ${orgId}))
      order by case o.layer when 'customer' then 0 when 'industry' then 1 else 2 end,
               o.version desc
      limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toClass(row);
  }

  async findClassById(orgId: Id, classId: Id): Promise<OntologyClassRecord | undefined> {
    const result = await sql<ClassRow>`
      select c.id, c.ontology_id, c.parent_id, c.name, o.layer, o.version
      from ontology_classes c
      join ontologies o on o.id = c.ontology_id
      where c.id = ${classId}
        and o.status = 'active'
        and (o.layer in ('platform', 'industry') or (o.layer = 'customer' and o.org_id = ${orgId}))
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toClass(row);
  }

  async findRelationType(orgId: Id, name: string): Promise<OntologyRelationRecord | undefined> {
    const result = await sql<RelationRow>`
      select r.id, r.ontology_id, r.name, r.subject_class_id, r.object_class_id,
             o.layer, o.version
      from ontology_relations r
      join ontologies o on o.id = r.ontology_id
      where r.name = ${name}
        and o.status = 'active'
        and (o.layer in ('platform', 'industry') or (o.layer = 'customer' and o.org_id = ${orgId}))
      order by case o.layer when 'customer' then 0 when 'industry' then 1 else 2 end,
               o.version desc
      limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRelation(row);
  }

  async findRelationTypeById(orgId: Id, id: Id): Promise<OntologyRelationRecord | undefined> {
    const result = await sql<RelationRow>`
      select r.id, r.ontology_id, r.name, r.subject_class_id, r.object_class_id,
             o.layer, o.version
      from ontology_relations r
      join ontologies o on o.id = r.ontology_id
      where r.id = ${id}
        and o.status = 'active'
        and (o.layer in ('platform', 'industry') or (o.layer = 'customer' and o.org_id = ${orgId}))
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRelation(row);
  }

  async classAncestry(classId: Id): Promise<Id[]> {
    const result = await sql<{ id: string }>`
      with recursive chain as (
        select id, parent_id, 0 as depth from ontology_classes where id = ${classId}
        union all
        select c.id, c.parent_id, chain.depth + 1
        from ontology_classes c
        join chain on c.id = chain.parent_id
      )
      select id from chain order by depth
    `.execute(this.db);
    return result.rows.map((row) => Number(row.id));
  }

  async propertiesForClasses(classIds: Id[]): Promise<OntologyPropertyRecord[]> {
    if (classIds.length === 0) return [];
    const result = await sql<PropertyRow>`
      select class_id, name, type, required
      from ontology_properties
      where class_id = any(${classIds}::bigint[])
    `.execute(this.db);
    return result.rows.map((row) => ({
      classId: Number(row.class_id),
      name: row.name,
      type: row.type,
      required: row.required,
    }));
  }

  async list(orgId: Id, layer: Layer | undefined): Promise<OntologySummary[]> {
    const result = await sql<SummaryRow>`
      select o.public_id, o.layer, o.name, o.version,
        (select count(*)::int from ontology_classes c where c.ontology_id = o.id) as class_count,
        (select count(*)::int from ontology_relations r where r.ontology_id = o.id) as relation_count
      from ontologies o
      where o.status = 'active'
        and (o.layer in ('platform', 'industry') or (o.layer = 'customer' and o.org_id = ${orgId}))
        ${layer === undefined ? sql`` : sql`and o.layer = ${layer}`}
      order by case o.layer when 'customer' then 0 when 'industry' then 1 else 2 end,
               o.name, o.version desc
    `.execute(this.db);
    return result.rows.map((row) => ({
      publicId: row.public_id,
      layer: row.layer,
      name: row.name,
      version: row.version,
      classCount: Number(row.class_count),
      relationCount: Number(row.relation_count),
    }));
  }
}
