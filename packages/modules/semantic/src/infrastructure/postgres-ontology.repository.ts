import { sql } from "kysely";
import { AppError, createId, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  OntologyRepository,
  OntologySummary,
} from "../application/ports.js";
import type {
  Ontology,
  OntologyClass,
  OntologyProperty,
  OntologyPropertyType,
  OntologyRelation,
} from "../domain/ontology.js";

type Layer = "platform" | "industry" | "customer";

interface AdminClassRow {
  id: string;
  ontology_id: string;
  parent_id: string | null;
  name: string;
  description: string;
  class_key: string | null;
}

interface OntologyRow {
  id: string;
  public_id: string;
  layer: Layer;
  org_id: string | null;
  name: string;
  version: number;
  status: string;
}

interface AdminRelationRow {
  id: string;
  ontology_id: string;
  name: string;
  subject_class_id: string | null;
  object_class_id: string | null;
  relation_key: string | null;
  match_weight: string;
  excludes_matching: boolean;
}

interface AdminPropertyRow {
  id: string;
  class_id: string;
  name: string;
  type: OntologyPropertyType;
  required: boolean;
  enum_values: unknown[] | null;
  property_key: string | null;
  is_identifier: boolean;
}

interface SummaryRow {
  public_id: string;
  layer: Layer;
  name: string;
  version: number;
  class_count: number;
  relation_count: number;
}

export class PostgresOntologyRepository implements OntologyRepository {
  constructor(private readonly db: Db) {}

  async classKeyById(classId: Id): Promise<string | undefined> {
    const result = await sql<{ class_key: string }>`
      select coalesce(class_key, lower(name)) as class_key
      from ontology_classes where id = ${classId}
    `.execute(this.db);
    return result.rows[0]?.class_key;
  }

  async relationKeyById(relationId: Id): Promise<string | undefined> {
    const result = await sql<{ relation_key: string }>`
      select coalesce(relation_key, lower(name)) as relation_key
      from ontology_relations where id = ${relationId}
    `.execute(this.db);
    return result.rows[0]?.relation_key;
  }

  async classIdByKey(ontologyVersionId: Id, classKey: string): Promise<Id | undefined> {
    const result = await sql<{ id: string }>`
      select id from ontology_classes
      where ontology_id = ${ontologyVersionId}
        and coalesce(class_key, lower(name)) = ${classKey}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : Number(row.id);
  }

  async relationIdByKey(ontologyVersionId: Id, relationKey: string): Promise<Id | undefined> {
    const result = await sql<{ id: string }>`
      select id from ontology_relations
      where ontology_id = ${ontologyVersionId}
        and coalesce(relation_key, lower(name)) = ${relationKey}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : Number(row.id);
  }

  async propertyIdByKey(
    ontologyVersionId: Id,
    classKey: string,
    propertyKey: string,
  ): Promise<Id | undefined> {
    const result = await sql<{ id: string }>`
      select p.id from ontology_properties p
      join ontology_classes c on c.id = p.class_id
      where c.ontology_id = ${ontologyVersionId}
        and coalesce(c.class_key, lower(c.name)) = ${classKey}
        and coalesce(p.property_key, lower(p.name)) = ${propertyKey}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : Number(row.id);
  }

  async list(orgId: Id, layer: Layer | undefined): Promise<OntologySummary[]> {
    const result = await sql<SummaryRow>`
      select o.public_id, o.layer, o.name, o.version,
        (select count(*)::int from ontology_classes c where c.ontology_id = o.id) as class_count,
        (select count(*)::int from ontology_relations r where r.ontology_id = o.id) as relation_count
      from ontologies o
      where o.status in ('active', 'published')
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

  async insertCustomerOntology(input: { orgId: Id; name: string }): Promise<Ontology> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await sql<OntologyRow>`
        insert into ontologies (public_id, layer, org_id, name, version)
        values (${createId()}, 'customer', ${input.orgId}, ${input.name}, 1)
        on conflict (public_id) do nothing
        returning id, public_id, layer, org_id, name, version, status
      `.execute(this.db);
      const row = result.rows[0];
      if (row !== undefined) {
        return {
          id: Number(row.id),
          publicId: row.public_id,
          layer: row.layer,
          orgId: row.org_id === null ? null : Number(row.org_id),
          name: row.name,
          version: row.version,
          status: row.status as Ontology["status"],
        };
      }
    }
    throw new AppError("conflict", 409, "ontology insert failed");
  }

  async findOntologyById(id: Id): Promise<Ontology | undefined> {
    const result = await sql<OntologyRow>`
      select id, public_id, layer, org_id, name, version, status
      from ontologies where id = ${id}
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return {
      id: Number(row.id),
      publicId: row.public_id,
      layer: row.layer,
      orgId: row.org_id === null ? null : Number(row.org_id),
      name: row.name,
      version: row.version,
      status: row.status as Ontology["status"],
    };
  }

  async bumpVersion(ontologyId: Id): Promise<number> {
    const result = await sql<{ version: number }>`
      update ontologies set version = version + 1, updated_at = now()
      where id = ${ontologyId}
      returning version
    `.execute(this.db);
    return result.rows[0]?.version ?? 0;
  }

  async listClasses(ontologyId: Id): Promise<OntologyClass[]> {
    const result = await sql<AdminClassRow>`
      select id, ontology_id, parent_id, name, description, class_key
      from ontology_classes where ontology_id = ${ontologyId}
      order by id
    `.execute(this.db);
    return result.rows.map(toOntologyClass);
  }

  async listProperties(ontologyId: Id): Promise<OntologyProperty[]> {
    const result = await sql<AdminPropertyRow>`
      select p.id, p.class_id, p.name, p.type, p.required, p.enum_values,
             p.property_key, p.is_identifier
      from ontology_properties p
      join ontology_classes c on c.id = p.class_id
      where c.ontology_id = ${ontologyId}
      order by p.id
    `.execute(this.db);
    return result.rows.map((row) => ({
      id: Number(row.id),
      classId: Number(row.class_id),
      name: row.name,
      type: row.type as OntologyPropertyType,
      required: row.required,
      enumValues: row.enum_values,
      propertyKey: row.property_key,
      isIdentifier: row.is_identifier,
    }));
  }

  async createClass(input: {
    ontologyId: Id;
    name: string;
    description: string;
    properties: Array<{ name: string; type: OntologyPropertyType; required: boolean }>;
  }): Promise<OntologyClass> {
    // Logical keys are generated once at creation and immutable afterwards.
    const classKey = input.name.toLowerCase();
    if ((await this.classIdByKey(input.ontologyId, classKey)) !== undefined) {
      throw new AppError("conflict", 409, "class key already exists");
    }
    const result = await sql<AdminClassRow>`
      insert into ontology_classes (ontology_id, name, description, class_key)
      values (${input.ontologyId}, ${input.name}, ${input.description}, ${classKey})
      returning id, ontology_id, parent_id, name, description, class_key
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) {
      throw new AppError("conflict", 409, "class insert failed");
    }
    const created = toOntologyClass(row);
    await this.replaceProperties(created.id, input.properties);
    return created;
  }

  async updateClass(input: {
    ontologyId: Id;
    classId: Id;
    name: string | undefined;
    description: string | undefined;
    properties: Array<{ name: string; type: OntologyPropertyType; required: boolean }> | undefined;
  }): Promise<OntologyClass | undefined> {
    const result = await sql<AdminClassRow>`
      update ontology_classes
      set name = coalesce(${input.name ?? null}, name),
          description = coalesce(${input.description ?? null}, description)
      where ontology_id = ${input.ontologyId} and id = ${input.classId}
      returning id, ontology_id, parent_id, name, description, class_key
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    if (input.properties !== undefined) {
      await this.replaceProperties(input.classId, input.properties);
    }
    return toOntologyClass(row);
  }

  private async replaceProperties(
    classId: Id,
    properties: Array<{ name: string; type: OntologyPropertyType; required: boolean }>,
  ): Promise<void> {
    const keys = properties.map((property) => property.name.toLowerCase());
    if (new Set(keys).size !== keys.length) {
      throw new AppError("invalid_argument", 400, "duplicate property key");
    }
    await sql`delete from ontology_properties where class_id = ${classId}`.execute(this.db);
    for (const property of properties) {
      await sql`
        insert into ontology_properties (class_id, name, type, required, property_key)
        values (${classId}, ${property.name}, ${property.type}, ${property.required},
                ${property.name.toLowerCase()})
      `.execute(this.db);
    }
  }

  async deleteClass(ontologyId: Id, classId: Id): Promise<boolean> {
    const result = await sql`
      delete from ontology_classes
      where ontology_id = ${ontologyId} and id = ${classId}
    `.execute(this.db);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async classInUse(classId: Id): Promise<boolean> {
    const result = await sql<{ present: boolean }>`
      select exists(select 1 from entities where class_id = ${classId}) as present
    `.execute(this.db);
    return result.rows[0]?.present === true;
  }

  async listRelations(ontologyId: Id): Promise<OntologyRelation[]> {
    const result = await sql<AdminRelationRow>`
      select id, ontology_id, name, subject_class_id, object_class_id,
             relation_key, match_weight, excludes_matching
      from ontology_relations where ontology_id = ${ontologyId}
      order by id
    `.execute(this.db);
    return result.rows.map(toOntologyRelation);
  }

  async createRelation(input: {
    ontologyId: Id;
    name: string;
    subjectClassId: Id | null;
    objectClassId: Id | null;
  }): Promise<OntologyRelation> {
    const relationKey = input.name.toLowerCase();
    if ((await this.relationIdByKey(input.ontologyId, relationKey)) !== undefined) {
      throw new AppError("conflict", 409, "relation key already exists");
    }
    const result = await sql<AdminRelationRow>`
      insert into ontology_relations (ontology_id, name, subject_class_id, object_class_id, relation_key)
      values (${input.ontologyId}, ${input.name}, ${input.subjectClassId}, ${input.objectClassId}, ${relationKey})
      returning id, ontology_id, name, subject_class_id, object_class_id,
                relation_key, match_weight, excludes_matching
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) {
      throw new AppError("conflict", 409, "relation type insert failed");
    }
    return toOntologyRelation(row);
  }

  async updateRelation(input: {
    ontologyId: Id;
    relationId: Id;
    subjectClassId: Id | null;
    objectClassId: Id | null;
  }): Promise<OntologyRelation | undefined> {
    const result = await sql<AdminRelationRow>`
      update ontology_relations
      set subject_class_id = ${input.subjectClassId}, object_class_id = ${input.objectClassId}
      where ontology_id = ${input.ontologyId} and id = ${input.relationId}
      returning id, ontology_id, name, subject_class_id, object_class_id,
                relation_key, match_weight, excludes_matching
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toOntologyRelation(row);
  }

  async deleteRelation(ontologyId: Id, relationId: Id): Promise<boolean> {
    const result = await sql`
      delete from ontology_relations
      where ontology_id = ${ontologyId} and id = ${relationId}
    `.execute(this.db);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async relationInUse(relationId: Id): Promise<boolean> {
    const result = await sql<{ present: boolean }>`
      select exists(select 1 from relations where relation_type_id = ${relationId}) as present
    `.execute(this.db);
    return result.rows[0]?.present === true;
  }

  async relationCardinalityFacts(input: {
    namespaceId: Id;
    relationKey: string;
    subjectId: Id;
    objectId: Id;
    subjectClassKeys?: readonly string[];
    objectClassKeys?: readonly string[];
    excludeRelationId?: Id;
  }): Promise<{ subjectEdgeCount: number; duplicateExists: boolean }> {
    const exclude = input.excludeRelationId;
    // Endpoint scopes are descendant-inclusive key sets; coalesce keeps legacy
    // rows (null class_key) matching by class name, exactly like impact.
    const subjectFilter =
      input.subjectClassKeys === undefined
        ? sql``
        : sql`and exists(select 1 from entities se join ontology_classes sc on sc.id = se.class_id
            where se.id = r.subject_id and coalesce(se.class_key, lower(sc.name)) = any(${input.subjectClassKeys}::text[]))`;
    const objectFilter =
      input.objectClassKeys === undefined
        ? sql``
        : sql`and exists(select 1 from entities oe join ontology_classes oc on oc.id = oe.class_id
            where oe.id = r.object_id and coalesce(oe.class_key, lower(oc.name)) = any(${input.objectClassKeys}::text[]))`;
    const counted = await sql<{ count: number }>`
      select count(*)::int as count from relations r
      join ontology_relations tr on tr.id = r.relation_type_id
      where r.namespace_id = ${input.namespaceId}
        and r.status not in ('deprecated', 'rejected')
        and coalesce(r.relation_key, lower(tr.name)) = ${input.relationKey}
        and r.subject_id = ${input.subjectId}
        ${exclude === undefined ? sql`` : sql`and r.id <> ${exclude}`}
        ${subjectFilter} ${objectFilter}
    `.execute(this.db);
    const duplicate = await sql<{ present: boolean }>`
      select exists(
        select 1 from relations r
        join ontology_relations tr on tr.id = r.relation_type_id
        where r.namespace_id = ${input.namespaceId}
          and r.status not in ('deprecated', 'rejected')
          and coalesce(r.relation_key, lower(tr.name)) = ${input.relationKey}
          and r.subject_id = ${input.subjectId} and r.object_id = ${input.objectId}
          ${exclude === undefined ? sql`` : sql`and r.id <> ${exclude}`}
          ${subjectFilter} ${objectFilter}
      ) as present
    `.execute(this.db);
    return {
      subjectEdgeCount: Number(counted.rows[0]?.count ?? 0),
      duplicateExists: duplicate.rows[0]?.present === true,
    };
  }

  async factOverlapExists(input: {
    namespaceId: Id;
    subjectId: Id;
    predicate: string;
    validFrom: Date;
    validTo: Date | null;
    excludeFactId?: Id;
  }): Promise<boolean> {
    const exclude = input.excludeFactId;
    const result = await sql<{ present: boolean }>`
      select exists(
        select 1 from facts f
        where f.namespace_id = ${input.namespaceId}
          and f.status not in ('deprecated', 'rejected')
          and f.subject_id = ${input.subjectId} and f.predicate = ${input.predicate}
          ${exclude === undefined ? sql`` : sql`and f.id <> ${exclude}`}
          and f.valid_from < ${input.validTo === null ? sql`'infinity'::timestamptz` : sql`${input.validTo}`}
          and ${input.validFrom} < coalesce(f.valid_to, 'infinity'::timestamptz)
      ) as present
    `.execute(this.db);
    return result.rows[0]?.present === true;
  }
}

function toOntologyClass(row: AdminClassRow): OntologyClass {
  return {
    id: Number(row.id),
    ontologyId: Number(row.ontology_id),
    parentId: row.parent_id === null ? null : Number(row.parent_id),
    name: row.name,
    description: row.description,
    classKey: row.class_key,
  };
}

function toOntologyRelation(row: AdminRelationRow): OntologyRelation {
  return {
    id: Number(row.id),
    ontologyId: Number(row.ontology_id),
    name: row.name,
    subjectClassId: row.subject_class_id === null ? null : Number(row.subject_class_id),
    objectClassId: row.object_class_id === null ? null : Number(row.object_class_id),
    relationKey: row.relation_key,
    matchWeight: Number(row.match_weight),
    excludesMatching: row.excludes_matching,
  };
}
