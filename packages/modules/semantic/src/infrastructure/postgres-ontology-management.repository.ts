import { sql, type Transaction } from "kysely";
import { AppError, createId, PostgresOutboxWriter, withTransaction, type Database, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  BindingGraphContext,
  UpgradeAffected,
  UpgradeBlocker,
} from "../application/graph-binding-ports.js";
import type {
  ClassCreateInput,
  ClassUpdateInput,
  ManagedClass,
  ManagedFamily,
  ManagedProperty,
  ManagedRelation,
  ManagedRule,
  ManagedStatus,
  ManagedSummary,
  ManagedVersion,
  ManagedVersionChainEntry,
  OntologyManagementRepository,
  OntologyManagementTransactions,
  PropertyInput,
  PublishImpact,
  RelationCreateInput,
  RelationUpdateInput,
} from "../application/ontology-management-ports.js";
import type { OntologyLayer, OntologyPropertyType } from "../domain/ontology.js";
import {
  mergeOntologyLayers,
  type OntologyLayerDefinition,
  type ResolvedOntologyView,
} from "../domain/ontology-resolution.js";
import { parseOntologyRule, type OntologyRule, type RuleSeverity } from "../domain/ontology-rules.js";
import { PostgresEovBindingRepository } from "./postgres-eov-binding.repository.js";

interface VersionRow {
  id: string;
  public_id: string;
  layer: OntologyLayer;
  org_id: string | null;
  name: string;
  description: string;
  version: number;
  status: ManagedStatus;
  published_at: Date | null;
  ontology_family_id: string;
  parent_family_id: string | null;
}

interface FamilyRow {
  id: string;
  public_id: string;
  layer: OntologyLayer;
  org_id: string | null;
  name: string;
  description: string;
  parent_family_id: string | null;
}

const MANAGED_STATUSES = sql`('draft', 'published', 'archived')`;

/** PG unique/FK violations surface as a clean 409, never a raw driver error. */
async function conflictOnConstraint<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "23505" || code === "23503") {
      throw new AppError("conflict", 409, "ontology change conflicts with existing rows");
    }
    throw error;
  }
}

function toVersion(row: VersionRow): ManagedVersion {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    layer: row.layer,
    orgId: row.org_id === null ? null : Number(row.org_id),
    name: row.name,
    description: row.description,
    version: Number(row.version),
    status: row.status,
    publishedAt: row.published_at,
    familyId: Number(row.ontology_family_id),
    parentFamilyId: row.parent_family_id === null ? null : Number(row.parent_family_id),
  };
}

function toFamily(row: FamilyRow): ManagedFamily {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    layer: row.layer,
    orgId: row.org_id === null ? null : Number(row.org_id),
    name: row.name,
    description: row.description,
    parentFamilyId: row.parent_family_id === null ? null : Number(row.parent_family_id),
  };
}

/**
 * Family-versioned ontology management persistence (task 2.1). All writes run
 * on the caller's transaction handle; legacy graph-local rows are never touched.
 * Child upserts preserve logical keys (no delete/reinsert of keyed rows).
 */
export class PostgresOntologyManagementRepository implements OntologyManagementRepository {
  private readonly binding: PostgresEovBindingRepository;

  constructor(private readonly trx: Transaction<Database>) {
    this.binding = new PostgresEovBindingRepository(trx, new PostgresOutboxWriter());
  }

  async findVersion(orgId: Id, publicId: string): Promise<ManagedVersion | undefined> {
    const result = await sql<VersionRow>`
      select id, public_id, layer, org_id, name, description, version, status,
             published_at, ontology_family_id, parent_family_id
      from ontologies
      where public_id = ${publicId} and ontology_family_id is not null
        and status in ${MANAGED_STATUSES}
        and (layer in ('platform', 'industry') or (layer = 'customer' and org_id = ${orgId}))
    `.execute(this.trx);
    const row = result.rows[0];
    return row === undefined ? undefined : toVersion(row);
  }

  async findFamily(orgId: Id, publicId: string): Promise<ManagedFamily | undefined> {
    const result = await sql<FamilyRow>`
      select f.id, f.public_id, f.layer, f.org_id, f.name, f.description,
             (select o.parent_family_id from ontologies o
              where o.ontology_family_id = f.id order by o.version desc limit 1) as parent_family_id
      from ontology_families f
      where f.public_id = ${publicId}
        and (f.layer in ('platform', 'industry') or (f.layer = 'customer' and f.org_id = ${orgId}))
    `.execute(this.trx);
    const row = result.rows[0];
    return row === undefined ? undefined : toFamily(row);
  }

  async familyById(familyId: Id): Promise<ManagedFamily | undefined> {
    const result = await sql<FamilyRow>`
      select f.id, f.public_id, f.layer, f.org_id, f.name, f.description,
             (select o.parent_family_id from ontologies o
              where o.ontology_family_id = f.id order by o.version desc limit 1) as parent_family_id
      from ontology_families f where f.id = ${familyId}
    `.execute(this.trx);
    const row = result.rows[0];
    return row === undefined ? undefined : toFamily(row);
  }

  async listVersions(orgId: Id, filters: {
    layer?: OntologyLayer;
    parentFamilyPublicId?: string;
    includeArchived: boolean;
  }): Promise<ManagedSummary[]> {
    const statuses = filters.includeArchived
      ? sql`('draft', 'published', 'archived')`
      : sql`('draft', 'published')`;
    let parentFamilyId: Id | undefined;
    if (filters.parentFamilyPublicId !== undefined) {
      const parent = await this.findFamily(orgId, filters.parentFamilyPublicId);
      if (parent === undefined) return [];
      parentFamilyId = parent.id;
    }
    const result = await sql<{
      public_id: string; layer: OntologyLayer; name: string; version: number; status: ManagedStatus;
      family_public_id: string; parent_family_public_id: string | null;
      class_count: number; relation_count: number;
    }>`
      select o.public_id, o.layer, o.name, o.version, o.status,
             f.public_id as family_public_id, pf.public_id as parent_family_public_id,
             (select count(*)::int from ontology_classes c where c.ontology_id = o.id) as class_count,
             (select count(*)::int from ontology_relations r where r.ontology_id = o.id) as relation_count
      from ontologies o
      join ontology_families f on f.id = o.ontology_family_id
      left join ontology_families pf on pf.id = o.parent_family_id
      where o.ontology_family_id is not null and o.status in ${statuses}
        and (o.layer in ('platform', 'industry') or (o.layer = 'customer' and o.org_id = ${orgId}))
        ${filters.layer === undefined ? sql`` : sql`and o.layer = ${filters.layer}`}
        ${parentFamilyId === undefined ? sql`` : sql`and o.parent_family_id = ${parentFamilyId}`}
      order by case o.layer when 'customer' then 0 when 'industry' then 1 else 2 end,
               f.name, o.version desc
    `.execute(this.trx);
    return result.rows.map((row) => ({
      publicId: row.public_id,
      layer: row.layer,
      name: row.name,
      version: Number(row.version),
      status: row.status,
      familyPublicId: row.family_public_id,
      parentFamilyPublicId: row.parent_family_public_id,
      classCount: Number(row.class_count),
      relationCount: Number(row.relation_count),
    }));
  }

  async versionChain(familyId: Id): Promise<ManagedVersionChainEntry[]> {
    const result = await sql<{ public_id: string; version: number; status: ManagedStatus }>`
      select public_id, version, status from ontologies
      where ontology_family_id = ${familyId} and status in ${MANAGED_STATUSES}
      order by version
    `.execute(this.trx);
    return result.rows.map((row) => ({
      publicId: row.public_id,
      version: Number(row.version),
      status: row.status,
    }));
  }

  async createFamilyDraft(input: {
    orgId: Id; name: string; description: string; parentFamilyId: Id | null; actorId: Id;
  }): Promise<ManagedVersion> {
    const family = await sql<Omit<FamilyRow, "parent_family_id">>`
      insert into ontology_families (public_id, layer, org_id, name, description, created_by)
      values (${createId()}, 'customer', ${input.orgId}, ${input.name}, ${input.description}, ${input.actorId})
      on conflict (layer, org_id, name) do nothing
      returning id, public_id, layer, org_id, name, description
    `.execute(this.trx);
    const familyRow = family.rows[0];
    if (familyRow === undefined) {
      throw new AppError("conflict", 409, "ontology family name already exists in this org");
    }
    const version = await sql<VersionRow>`
      insert into ontologies (public_id, layer, org_id, name, description, version, status,
                              ontology_family_id, parent_family_id, created_by)
      values (${createId()}, 'customer', ${input.orgId}, ${input.name}, ${input.description}, 1, 'draft',
              ${Number(familyRow.id)}, ${input.parentFamilyId}, ${input.actorId})
      returning id, public_id, layer, org_id, name, description, version, status,
                published_at, ontology_family_id, parent_family_id
    `.execute(this.trx);
    return toVersion(version.rows[0]!);
  }

  async cloneDraft(version: ManagedVersion, actorId: Id): Promise<ManagedVersion> {
    const existing = await sql<VersionRow>`
      select id, public_id, layer, org_id, name, description, version, status,
             published_at, ontology_family_id, parent_family_id
      from ontologies where ontology_family_id = ${version.familyId} and status = 'draft'
    `.execute(this.trx);
    if (existing.rows[0] !== undefined) return toVersion(existing.rows[0]);

    const published = await sql<VersionRow>`
      select id, public_id, layer, org_id, name, description, version, status,
             published_at, ontology_family_id, parent_family_id
      from ontologies where ontology_family_id = ${version.familyId} and status = 'published'
    `.execute(this.trx);
    const source = published.rows[0];
    if (source === undefined) {
      throw new AppError("conflict", 409, "ontology family has no published version to clone");
    }
    const max = await sql<{ max: number }>`
      select coalesce(max(version), 0)::int as max from ontologies where ontology_family_id = ${version.familyId}
    `.execute(this.trx);
    const nextVersion = Number(max.rows[0]!.max) + 1;
    const inserted = await conflictOnConstraint(() => sql<VersionRow>`
      insert into ontologies (public_id, layer, org_id, name, description, version, status,
                              ontology_family_id, parent_family_id, created_by)
      values (${createId()}, 'customer', ${version.orgId}, ${source.name}, ${source.description},
              ${nextVersion}, 'draft', ${version.familyId}, ${version.parentFamilyId}, ${actorId})
      returning id, public_id, layer, org_id, name, description, version, status,
                published_at, ontology_family_id, parent_family_id
    `.execute(this.trx));
    const draft = toVersion(inserted.rows[0]!);
    await this.copyChildren(Number(source.id), draft.id);
    return draft;
  }

  /** Copy classes/properties/relations/rules preserving keys; remap parent ids. */
  private async copyChildren(sourceId: Id, draftId: Id): Promise<void> {
    const classMap = new Map<number, number>();
    const classes = await sql<{ id: string; name: string; description: string; class_key: string | null; parent_id: string | null; deprecated: boolean }>`
      select id, name, description, class_key, parent_id, deprecated from ontology_classes
      where ontology_id = ${sourceId} order by id
    `.execute(this.trx);
    // Insert roots first so parent ids resolve; two passes handle any ordering.
    for (const row of classes.rows) {
      const inserted = await sql<{ id: string }>`
        insert into ontology_classes (ontology_id, name, description, class_key, deprecated)
        values (${draftId}, ${row.name}, ${row.description}, ${row.class_key}, ${row.deprecated})
        returning id
      `.execute(this.trx);
      classMap.set(Number(row.id), Number(inserted.rows[0]!.id));
    }
    for (const row of classes.rows) {
      if (row.parent_id === null) continue;
      // Uncopied parents are inherited ancestor rows: keep the original id
      // (published ancestors are immutable), same as createClass resolution.
      const newParent = classMap.get(Number(row.parent_id)) ?? Number(row.parent_id);
      const newId = classMap.get(Number(row.id));
      if (newId !== undefined) {
        await sql`update ontology_classes set parent_id = ${newParent} where id = ${newId}`.execute(this.trx);
      }
    }
    // Properties: copy per mapped class (keyed, no delete/reinsert).
    const properties = await sql<{ class_id: string; name: string; property_key: string | null; type: OntologyPropertyType; required: boolean; enum_values: unknown[] | null; is_identifier: boolean }>`
      select p.class_id, p.name, p.property_key, p.type, p.required, p.enum_values, p.is_identifier
      from ontology_properties p join ontology_classes c on c.id = p.class_id
      where c.ontology_id = ${sourceId} order by p.id
    `.execute(this.trx);
    for (const row of properties.rows) {
      const newClass = classMap.get(Number(row.class_id));
      if (newClass === undefined) continue;
      await sql`
        insert into ontology_properties (class_id, name, property_key, type, required, enum_values, is_identifier)
        values (${newClass}, ${row.name}, ${row.property_key}, ${row.type}, ${row.required},
                ${row.enum_values === null ? null : JSON.stringify(row.enum_values)}::jsonb, ${row.is_identifier})
      `.execute(this.trx);
    }
    const relations = await sql<{ name: string; relation_key: string | null; subject_class_id: string | null; object_class_id: string | null; match_weight: string; excludes_matching: boolean }>`
      select name, relation_key, subject_class_id, object_class_id, match_weight, excludes_matching
      from ontology_relations where ontology_id = ${sourceId} order by id
    `.execute(this.trx);
    for (const row of relations.rows) {
      // Uncopied endpoint classes are inherited ancestor rows: keep original ids.
      const subject = row.subject_class_id === null ? null : classMap.get(Number(row.subject_class_id)) ?? Number(row.subject_class_id);
      const object = row.object_class_id === null ? null : classMap.get(Number(row.object_class_id)) ?? Number(row.object_class_id);
      await sql`
        insert into ontology_relations (ontology_id, name, relation_key, subject_class_id, object_class_id, match_weight, excludes_matching)
        values (${draftId}, ${row.name}, ${row.relation_key}, ${subject}, ${object}, ${row.match_weight}, ${row.excludes_matching})
      `.execute(this.trx);
    }
    const rules = await sql<{ severity: RuleSeverity; expr_json: unknown }>`
      select severity, expr_json from ontology_rules where ontology_id = ${sourceId} and expr_json is not null order by id
    `.execute(this.trx);
    for (const row of rules.rows) {
      await sql`
        insert into ontology_rules (ontology_id, severity, expr_json)
        values (${draftId}, ${row.severity}, ${JSON.stringify(row.expr_json)}::jsonb)
      `.execute(this.trx);
    }
  }

  async patchDraft(versionId: Id, patch: { name?: string; description?: string; parentFamilyId?: Id | null }): Promise<ManagedVersion> {
    const result = await conflictOnConstraint(() => sql<VersionRow>`
      update ontologies set
        name = coalesce(${patch.name ?? null}, name),
        description = coalesce(${patch.description ?? null}, description),
        parent_family_id = case when ${patch.parentFamilyId === undefined} then parent_family_id else ${patch.parentFamilyId ?? null} end,
        updated_at = now()
      where id = ${versionId} and status = 'draft'
      returning id, public_id, layer, org_id, name, description, version, status,
                published_at, ontology_family_id, parent_family_id
    `.execute(this.trx));
    const row = result.rows[0];
    if (row === undefined) throw new AppError("ontology_not_draft", 409, "only draft ontologies can be modified");
    return toVersion(row);
  }

  async publishDraft(version: ManagedVersion): Promise<ManagedVersion> {
    return conflictOnConstraint(async () => {
      // Family scope-name uniqueness must hold before the name/description sync
      // (uk_ontology_families_scope_name); a different family owns the name.
      const clash = await sql<{ id: string }>`
        select id from ontology_families
        where layer = ${version.layer} and org_id is not distinct from ${version.orgId}
          and name = ${version.name} and id <> ${version.familyId}
      `.execute(this.trx);
      if (clash.rows[0] !== undefined) {
        throw new AppError("conflict", 409, "ontology family name already exists in this scope");
      }
      // Archive the prior published row (status only; published_at immutable).
      await sql`
        update ontologies set status = 'archived', updated_at = now()
        where ontology_family_id = ${version.familyId} and status = 'published'
      `.execute(this.trx);
      await sql`
        update ontologies set status = 'published', published_at = now(), updated_at = now()
        where id = ${version.id} and status = 'draft'
      `.execute(this.trx);
      await sql`
        update ontology_families set name = ${version.name}, description = ${version.description}
        where id = ${version.familyId}
      `.execute(this.trx);
      const row = (await sql<VersionRow>`
        select id, public_id, layer, org_id, name, description, version, status,
               published_at, ontology_family_id, parent_family_id
        from ontologies where id = ${version.id}
      `.execute(this.trx)).rows[0];
      if (row === undefined) throw new AppError("internal_error", 500, "published ontology row missing");
      return toVersion(row);
    });
  }

  async deleteDraft(version: ManagedVersion): Promise<void> {
    if (version.publishedAt !== null) {
      throw new AppError("conflict", 409, "published draft cannot be deleted");
    }
    const referenced = await sql<{ present: boolean }>`
      select exists(select 1 from ontology_effective_version_members where ontology_version_id = ${version.id}) as present
    `.execute(this.trx);
    if (referenced.rows[0]?.present === true) {
      throw new AppError("conflict", 409, "ontology version is referenced by an effective ontology");
    }
    await sql`delete from ontology_rules where ontology_id = ${version.id}`.execute(this.trx);
    await sql`delete from ontology_relations where ontology_id = ${version.id}`.execute(this.trx);
    await sql`
      delete from ontology_properties p using ontology_classes c
      where p.class_id = c.id and c.ontology_id = ${version.id}
    `.execute(this.trx);
    await sql`delete from ontology_classes where ontology_id = ${version.id}`.execute(this.trx);
    await sql`delete from ontologies where id = ${version.id} and status = 'draft'`.execute(this.trx);

    const otherVersions = await sql<{ count: number }>`
      select count(*)::int as count from ontologies where ontology_family_id = ${version.familyId}
    `.execute(this.trx);
    const childFamilies = await sql<{ count: number }>`
      select count(*)::int as count from ontology_families f
      where exists (
        select 1 from ontologies o
        where o.ontology_family_id = f.id and o.parent_family_id = ${version.familyId}
      )
    `.execute(this.trx);
    if (Number(otherVersions.rows[0]!.count) > 0 || Number(childFamilies.rows[0]!.count) > 0) {
      throw new AppError("ontology_family_in_use", 409, "ontology family still has versions or child families");
    }
    await conflictOnConstraint(() =>
      sql`delete from ontology_families where id = ${version.familyId}`.execute(this.trx),
    );
  }

  async listClasses(versionId: Id): Promise<ManagedClass[]> {
    const classes = await sql<{ id: string; name: string; description: string; class_key: string | null; parent_id: string | null; parent_key: string | null; deprecated: boolean }>`
      select c.id, c.name, c.description, c.class_key, c.parent_id,
             coalesce(p.class_key, lower(p.name)) as parent_key, c.deprecated
      from ontology_classes c
      left join ontology_classes p on p.id = c.parent_id
      where c.ontology_id = ${versionId} order by c.id
    `.execute(this.trx);
    const properties = await this.propertiesOf(versionId);
    return classes.rows.map((row) => ({
      id: Number(row.id),
      key: row.class_key ?? row.name.toLowerCase(),
      name: row.name,
      description: row.description,
      parentId: row.parent_id === null ? null : Number(row.parent_id),
      parentKey: row.parent_id === null ? null : row.parent_key,
      deprecated: row.deprecated,
      properties: properties.get(Number(row.id)) ?? [],
    }));
  }

  private async propertiesOf(versionId: Id): Promise<Map<number, ManagedProperty[]>> {
    const rows = await sql<{ id: string; class_id: string; name: string; property_key: string | null; type: OntologyPropertyType; required: boolean; enum_values: unknown[] | null; is_identifier: boolean }>`
      select p.id, p.class_id, p.name, p.property_key, p.type, p.required, p.enum_values, p.is_identifier
      from ontology_properties p join ontology_classes c on c.id = p.class_id
      where c.ontology_id = ${versionId} order by p.id
    `.execute(this.trx);
    const map = new Map<number, ManagedProperty[]>();
    for (const row of rows.rows) {
      const list = map.get(Number(row.class_id)) ?? [];
      list.push({
        id: Number(row.id),
        key: row.property_key ?? row.name.toLowerCase(),
        name: row.name,
        type: row.type,
        required: row.required,
        enumValues: row.enum_values,
        isIdentifier: row.is_identifier,
      });
      map.set(Number(row.class_id), list);
    }
    return map;
  }

  async listRelations(versionId: Id): Promise<ManagedRelation[]> {
    const relations = await sql<{ id: string; name: string; relation_key: string | null; subject_class_key: string | null; object_class_key: string | null; match_weight: string; excludes_matching: boolean }>`
      select r.id, r.name, r.relation_key,
             coalesce(sc.class_key, lower(sc.name)) as subject_class_key,
             coalesce(oc.class_key, lower(oc.name)) as object_class_key,
             r.match_weight, r.excludes_matching
      from ontology_relations r
      left join ontology_classes sc on sc.id = r.subject_class_id
      left join ontology_classes oc on oc.id = r.object_class_id
      where r.ontology_id = ${versionId} order by r.id
    `.execute(this.trx);
    return relations.rows.map((row) => ({
      id: Number(row.id),
      key: row.relation_key ?? row.name.toLowerCase(),
      name: row.name,
      subjectClassKey: row.subject_class_key,
      objectClassKey: row.object_class_key,
      matchWeight: Number(row.match_weight),
      excludesMatching: row.excludes_matching,
    }));
  }

  async listRules(versionId: Id): Promise<ManagedRule[]> {
    const rows = await sql<{ id: string; severity: RuleSeverity; expr_json: unknown }>`
      select id, severity, expr_json from ontology_rules
      where ontology_id = ${versionId} and expr_json is not null order by id
    `.execute(this.trx);
    return rows.rows.map((row) => ({ id: Number(row.id), severity: row.severity, rule: parseOntologyRule(row.expr_json) }));
  }

  async classRow(classId: Id): Promise<{ ontologyId: Id; key: string } | undefined> {
    const row = (await sql<{ ontology_id: string; class_key: string | null; name: string }>`
      select ontology_id, class_key, name from ontology_classes where id = ${classId}
    `.execute(this.trx)).rows[0];
    return row === undefined ? undefined : { ontologyId: Number(row.ontology_id), key: row.class_key ?? row.name.toLowerCase() };
  }

  async relationRow(relationId: Id): Promise<{ ontologyId: Id; key: string } | undefined> {
    const row = (await sql<{ ontology_id: string; relation_key: string | null; name: string }>`
      select ontology_id, relation_key, name from ontology_relations where id = ${relationId}
    `.execute(this.trx)).rows[0];
    return row === undefined ? undefined : { ontologyId: Number(row.ontology_id), key: row.relation_key ?? row.name.toLowerCase() };
  }

  async ruleRow(ruleId: Id): Promise<{ ontologyId: Id; severity: RuleSeverity; rule: OntologyRule } | undefined> {
    const row = (await sql<{ ontology_id: string; severity: RuleSeverity; expr_json: unknown }>`
      select ontology_id, severity, expr_json from ontology_rules where id = ${ruleId}
    `.execute(this.trx)).rows[0];
    if (row === undefined || row.expr_json === null) return undefined;
    return { ontologyId: Number(row.ontology_id), severity: row.severity, rule: parseOntologyRule(row.expr_json) };
  }

  async effectiveView(versionId: Id): Promise<ResolvedOntologyView> {
    const version = await this.versionRow(versionId);
    const layers = await this.chainLayers(version.parent_family_id === null ? null : Number(version.parent_family_id), null);
    layers.push(await this.binding.loadLayer(versionId, {
      layer: version.layer,
      familyId: Number(version.ontology_family_id),
      ontologyVersionId: versionId,
      version: Number(version.version),
    }));
    return mergeOntologyLayers(layers);
  }

  async childRowIds(versionId: Id): Promise<{
    classes: Map<string, Id>;
    relations: Map<string, Id>;
    properties: Map<string, Id>;
  }> {
    const version = await this.versionRow(versionId);
    const chain = await this.chainRows(version.parent_family_id === null ? null : Number(version.parent_family_id), null);
    const ids = [...chain.map((row) => Number(row.id)), versionId];
    const classes = new Map<string, Id>();
    const relations = new Map<string, Id>();
    const properties = new Map<string, Id>();
    // Root -> leaf so a local override row wins over the inherited row id.
    for (const id of ids) {
      const classRows = await sql<{ id: string; key: string }>`
        select id, coalesce(class_key, lower(name)) as key from ontology_classes
        where ontology_id = ${id} order by id
      `.execute(this.trx);
      for (const row of classRows.rows) classes.set(row.key, Number(row.id));
      const relationRows = await sql<{ id: string; key: string }>`
        select id, coalesce(relation_key, lower(name)) as key from ontology_relations
        where ontology_id = ${id} order by id
      `.execute(this.trx);
      for (const row of relationRows.rows) relations.set(row.key, Number(row.id));
      const propertyRows = await sql<{ id: string; class_key: string; key: string }>`
        select p.id, coalesce(c.class_key, lower(c.name)) as class_key,
               coalesce(p.property_key, lower(p.name)) as key
        from ontology_properties p join ontology_classes c on c.id = p.class_id
        where c.ontology_id = ${id} order by p.id
      `.execute(this.trx);
      for (const row of propertyRows.rows) properties.set(`${row.class_key}.${row.key}`, Number(row.id));
    }
    return { classes, relations, properties };
  }

  async versionLabels(ids: Id[]): Promise<Map<Id, { ontologyPublicId: string; familyPublicId: string | null }>> {
    const labels = new Map<Id, { ontologyPublicId: string; familyPublicId: string | null }>();
    if (ids.length === 0) return labels;
    const rows = await sql<{ id: string; public_id: string; family_public_id: string | null }>`
      select o.id, o.public_id, f.public_id as family_public_id
      from ontologies o
      left join ontology_families f on f.id = o.ontology_family_id
      where o.id = any(${ids})
    `.execute(this.trx);
    for (const row of rows.rows) {
      labels.set(Number(row.id), { ontologyPublicId: row.public_id, familyPublicId: row.family_public_id });
    }
    return labels;
  }

  private async versionRow(versionId: Id): Promise<VersionRow> {
    const row = (await sql<VersionRow>`
      select id, public_id, layer, org_id, name, description, version, status,
             published_at, ontology_family_id, parent_family_id
      from ontologies where id = ${versionId}
    `.execute(this.trx)).rows[0];
    if (row === undefined) throw new AppError("not_found", 404, "ontology version not found");
    return row;
  }

  /** Walk published ancestors root->leaf; `override` substitutes a draft for its family. */
  private async chainRows(
    startFamilyId: Id | null,
    override: { familyId: Id; versionId: Id } | null,
  ): Promise<VersionRow[]> {
    const chain: VersionRow[] = [];
    const visited = new Set<Id>();
    let familyId = startFamilyId;
    while (familyId !== null) {
      if (visited.has(familyId)) {
        throw new AppError("ontology_conflict", 422, "ontology family chain contains a cycle");
      }
      visited.add(familyId);
      let row: VersionRow | undefined;
      if (override !== null && override.familyId === familyId) {
        row = (await sql<VersionRow>`
          select id, public_id, layer, org_id, name, description, version, status,
                 published_at, ontology_family_id, parent_family_id
          from ontologies where id = ${override.versionId}
        `.execute(this.trx)).rows[0];
      } else {
        row = (await sql<VersionRow>`
          select id, public_id, layer, org_id, name, description, version, status,
                 published_at, ontology_family_id, parent_family_id
          from ontologies where ontology_family_id = ${familyId} and status = 'published'
        `.execute(this.trx)).rows[0];
      }
      if (row === undefined) {
        throw new AppError("ontology_not_published", 409, `ontology family ${familyId} has no published version`);
      }
      chain.push(row);
      familyId = row.parent_family_id === null ? null : Number(row.parent_family_id);
    }
    return chain.reverse();
  }

  private async chainLayers(
    startFamilyId: Id | null,
    override: { familyId: Id; versionId: Id } | null,
  ): Promise<OntologyLayerDefinition[]> {
    const rows = await this.chainRows(startFamilyId, override);
    const layers: OntologyLayerDefinition[] = [];
    for (const row of rows) {
      layers.push(await this.binding.loadLayer(Number(row.id), {
        layer: row.layer,
        familyId: Number(row.ontology_family_id),
        ontologyVersionId: Number(row.id),
        version: Number(row.version),
      }));
    }
    return layers;
  }

  async createClass(versionId: Id, input: ClassCreateInput): Promise<ManagedClass> {
    const key = input.name.toLowerCase();
    if (key === "") throw new AppError("invalid_argument", 400, "class name is required");
    if ((await this.classIdByKey(versionId, key)) !== undefined) {
      throw new AppError("conflict", 409, "class key already exists");
    }
    let parentId: Id | null = null;
    if (input.parentKey !== undefined && input.parentKey !== null) {
      // The parent may be inherited; reference its row in the declaring version.
      parentId = (await this.childRowIds(versionId)).classes.get(input.parentKey) ?? null;
      if (parentId === null) throw new AppError("ontology_conflict", 422, `parent class '${input.parentKey}' not found`);
    }
    const inserted = await sql<{ id: string }>`
      insert into ontology_classes (ontology_id, name, description, class_key, parent_id, deprecated)
      values (${versionId}, ${input.name}, ${input.description ?? ""}, ${key}, ${parentId}, ${input.deprecated ?? false})
      returning id
    `.execute(this.trx);
    const classId = Number(inserted.rows[0]!.id);
    await this.upsertProperties(classId, input.properties ?? []);
    return (await this.listClasses(versionId)).find((cls) => cls.id === classId)!;
  }

  async updateClass(versionId: Id, classId: Id, input: ClassUpdateInput): Promise<ManagedClass> {
    const result = await sql<{ id: string }>`
      update ontology_classes set
        name = coalesce(${input.name ?? null}, name),
        description = coalesce(${input.description ?? null}, description),
        deprecated = coalesce(${input.deprecated ?? null}, deprecated)
      where ontology_id = ${versionId} and id = ${classId}
      returning id
    `.execute(this.trx);
    if (result.rows[0] === undefined) throw new AppError("not_found", 404, "ontology class not found");
    if (input.properties !== undefined) await this.upsertProperties(classId, input.properties);
    return (await this.listClasses(versionId)).find((cls) => cls.id === classId)!;
  }

  /** Key-preserving property upsert: insert new keys, update existing, delete removed. */
  private async upsertProperties(classId: Id, properties: PropertyInput[]): Promise<void> {
    const keys = properties.map((property) => property.key ?? property.name.toLowerCase());
    if (new Set(keys).size !== keys.length) {
      throw new AppError("invalid_argument", 400, "duplicate property key");
    }
    const existing = await sql<{ id: string; property_key: string | null; name: string }>`
      select id, property_key, name from ontology_properties where class_id = ${classId}
    `.execute(this.trx);
    const existingByKey = new Map(existing.rows.map((row) => [row.property_key ?? row.name.toLowerCase(), Number(row.id)]));
    const wanted = new Set(keys);
    for (const row of existing.rows) {
      const key = row.property_key ?? row.name.toLowerCase();
      if (!wanted.has(key)) {
        await sql`delete from ontology_properties where id = ${Number(row.id)}`.execute(this.trx);
      }
    }
    for (const property of properties) {
      const key = property.key ?? property.name.toLowerCase();
      const enumJson = property.enumValues === undefined || property.enumValues === null ? null : JSON.stringify(property.enumValues);
      const existingId = existingByKey.get(key);
      if (existingId === undefined) {
        await sql`
          insert into ontology_properties (class_id, name, property_key, type, required, enum_values, is_identifier)
          values (${classId}, ${property.name}, ${key}, ${property.type}, ${property.required}, ${enumJson}::jsonb, ${property.isIdentifier ?? false})
        `.execute(this.trx);
      } else {
        await sql`
          update ontology_properties set name = ${property.name}, type = ${property.type},
            required = ${property.required}, enum_values = ${enumJson}::jsonb, is_identifier = ${property.isIdentifier ?? false}
          where id = ${existingId}
        `.execute(this.trx);
      }
    }
  }

  async deleteClass(versionId: Id, classId: Id): Promise<void> {
    await sql`delete from ontology_properties where class_id = ${classId}`.execute(this.trx);
    const result = await conflictOnConstraint(() =>
      sql`delete from ontology_classes where ontology_id = ${versionId} and id = ${classId}`.execute(this.trx),
    );
    if (Number(result.numAffectedRows ?? 0) === 0) throw new AppError("not_found", 404, "ontology class not found");
  }

  async createRelation(versionId: Id, input: RelationCreateInput): Promise<ManagedRelation> {
    const key = input.name.toLowerCase();
    if ((await this.relationIdByKey(versionId, key)) !== undefined) {
      throw new AppError("conflict", 409, "relation key already exists");
    }
    const subject = await this.endpointId(versionId, input.subjectClassKey ?? null);
    const object = await this.endpointId(versionId, input.objectClassKey ?? null);
    const inserted = await sql<{ id: string }>`
      insert into ontology_relations (ontology_id, name, relation_key, subject_class_id, object_class_id, match_weight, excludes_matching)
      values (${versionId}, ${input.name}, ${key}, ${subject}, ${object}, ${input.matchWeight ?? 1}, ${input.excludesMatching ?? false})
      returning id
    `.execute(this.trx);
    const relationId = Number(inserted.rows[0]!.id);
    return (await this.listRelations(versionId)).find((relation) => relation.id === relationId)!;
  }

  async updateRelation(versionId: Id, relationId: Id, input: RelationUpdateInput): Promise<ManagedRelation> {
    const result = await sql<{ id: string }>`
      update ontology_relations set
        name = coalesce(${input.name ?? null}, name),
        match_weight = coalesce(${input.matchWeight ?? null}, match_weight),
        excludes_matching = coalesce(${input.excludesMatching ?? null}, excludes_matching)
      where ontology_id = ${versionId} and id = ${relationId}
      returning id
    `.execute(this.trx);
    if (result.rows[0] === undefined) throw new AppError("not_found", 404, "ontology relation not found");
    return (await this.listRelations(versionId)).find((relation) => relation.id === relationId)!;
  }

  async deleteRelation(versionId: Id, relationId: Id): Promise<void> {
    const result = await conflictOnConstraint(() =>
      sql`delete from ontology_relations where ontology_id = ${versionId} and id = ${relationId}`.execute(this.trx),
    );
    if (Number(result.numAffectedRows ?? 0) === 0) throw new AppError("not_found", 404, "ontology relation not found");
  }

  async createRule(versionId: Id, severity: RuleSeverity, rule: OntologyRule): Promise<ManagedRule> {
    const inserted = await sql<{ id: string }>`
      insert into ontology_rules (ontology_id, severity, expr_json)
      values (${versionId}, ${severity}, ${JSON.stringify(rule)}::jsonb)
      returning id
    `.execute(this.trx);
    return { id: Number(inserted.rows[0]!.id), severity, rule };
  }

  async updateRule(versionId: Id, ruleId: Id, patch: { severity?: RuleSeverity; rule?: OntologyRule }): Promise<ManagedRule> {
    const current = await this.ruleRow(ruleId);
    if (current === undefined || current.ontologyId !== versionId) {
      throw new AppError("not_found", 404, "ontology rule not found");
    }
    const severity = patch.severity ?? current.severity;
    const rule = patch.rule ?? current.rule;
    await sql`
      update ontology_rules set severity = ${severity}, expr_json = ${JSON.stringify(rule)}::jsonb
      where ontology_id = ${versionId} and id = ${ruleId}
    `.execute(this.trx);
    return { id: ruleId, severity, rule };
  }

  async deleteRule(versionId: Id, ruleId: Id): Promise<void> {
    const result = await sql`delete from ontology_rules where ontology_id = ${versionId} and id = ${ruleId}`.execute(this.trx);
    if (Number(result.numAffectedRows ?? 0) === 0) throw new AppError("not_found", 404, "ontology rule not found");
  }

  async publishImpact(version: ManagedVersion): Promise<PublishImpact> {
    const graphs = await this.affectedGraphs(version.familyId);
    const blockers: UpgradeBlocker[] = [];
    const affected: UpgradeAffected = {
      entityCount: 0, relationCount: 0, factCount: 0, eventCount: 0,
      samples: { entities: [], relations: [], facts: [], events: [] },
    };
    for (const graph of graphs) {
      const current = await this.binding.currentView(graph);
      const graphCandidate = await this.candidateForGraph(graph, version);
      const impact = await this.binding.impact(graph, current?.resolvedView, graphCandidate);
      blockers.push(...impact.blockers);
      affected.entityCount += impact.affected.entityCount;
      affected.relationCount += impact.affected.relationCount;
      affected.factCount += impact.affected.factCount;
      affected.eventCount += impact.affected.eventCount;
      affected.samples.entities.push(...impact.affected.samples.entities);
      affected.samples.relations.push(...impact.affected.samples.relations);
      affected.samples.facts.push(...impact.affected.samples.facts);
      affected.samples.events.push(...impact.affected.samples.events);
    }
    return { blocked: blockers.length > 0, blockers, affected };
  }

  /** Graphs whose ontology family chain includes this family (descendants inclusive).
   * Parent links live on published version rows; the path guard stops cycles. */
  private async affectedGraphs(familyId: Id): Promise<BindingGraphContext[]> {
    const rows = await sql<{ id: string; public_id: string; org_id: string; namespace_id: string; ontology_id: string }>`
      with recursive descendants as (
        select ${familyId}::bigint as id, array[${familyId}::bigint] as path
        union all
        select o.ontology_family_id, d.path || o.ontology_family_id
        from ontologies o
        join descendants d on o.parent_family_id = d.id
        where o.status = 'published' and o.ontology_family_id is not null
          and not o.ontology_family_id = any(d.path)
      )
      select g.id, g.public_id, g.org_id, g.namespace_id, g.ontology_id
      from knowledge_graphs g
      join ontologies o on o.id = g.ontology_id
      where o.parent_family_id in (select id from descendants)
      order by g.id
    `.execute(this.trx);
    return rows.rows.map((row) => ({
      id: Number(row.id),
      publicId: row.public_id,
      orgId: Number(row.org_id),
      namespaceId: Number(row.namespace_id),
      ontologyId: Number(row.ontology_id),
    }));
  }

  /** Candidate view for one affected graph, substituting the draft as published. */
  private async candidateForGraph(graph: BindingGraphContext, draft: ManagedVersion): Promise<ResolvedOntologyView> {
    const local = (await sql<{ version: number; parent_family_id: string | null }>`
      select version, parent_family_id from ontologies where id = ${graph.ontologyId}
    `.execute(this.trx)).rows[0];
    if (local === undefined) throw new AppError("not_found", 404, "graph ontology not found");
    const layers = await this.chainLayers(
      local.parent_family_id === null ? null : Number(local.parent_family_id),
      { familyId: draft.familyId, versionId: draft.id },
    );
    layers.push(await this.binding.loadLayer(graph.ontologyId, {
      layer: "customer", familyId: null, ontologyVersionId: graph.ontologyId, version: Number(local.version),
    }));
    return mergeOntologyLayers(layers);
  }

  private async classIdByKey(versionId: Id, key: string): Promise<Id | undefined> {
    const row = (await sql<{ id: string }>`
      select id from ontology_classes
      where ontology_id = ${versionId} and coalesce(class_key, lower(name)) = ${key}
    `.execute(this.trx)).rows[0];
    return row === undefined ? undefined : Number(row.id);
  }

  private async relationIdByKey(versionId: Id, key: string): Promise<Id | undefined> {
    const row = (await sql<{ id: string }>`
      select id from ontology_relations
      where ontology_id = ${versionId} and coalesce(relation_key, lower(name)) = ${key}
    `.execute(this.trx)).rows[0];
    return row === undefined ? undefined : Number(row.id);
  }

  private async endpointId(versionId: Id, classKey: string | null): Promise<Id | null> {
    if (classKey === null) return null;
    // Endpoints may reference inherited classes; the row id can live upstream.
    const id = (await this.childRowIds(versionId)).classes.get(classKey);
    if (id === undefined) throw new AppError("ontology_conflict", 422, `relation endpoint '${classKey}' not found`);
    return id;
  }
}

/** One management use case = one transaction on a fresh repository handle. */
export class PostgresOntologyManagementTransactions implements OntologyManagementTransactions {
  constructor(private readonly db: Db) {}

  run<T>(fn: (repo: OntologyManagementRepository) => Promise<T>): Promise<T> {
    return withTransaction(this.db, (trx) => fn(new PostgresOntologyManagementRepository(trx)));
  }
}