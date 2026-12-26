import { createHash } from "node:crypto";
import { sql, type RawBuilder, type Transaction } from "kysely";
import {
  AppError,
  createId,
  getRequestContext,
  type Database,
  type OutboxWriter,
} from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  BindingChangeResult,
  BindingGraphContext,
  EovBindingRepository,
  EovCandidate,
  StoredEov,
  UpgradeAffected,
  UpgradeBlocker,
  UpgradeCandidateMember,
} from "../application/graph-binding-ports.js";
import type { OntologyBindingChangeKind } from "../domain/effective-ontology.js";
import type { OntologyLayer, OntologyPropertyType } from "../domain/ontology.js";
import {
  isResolvedOntologyView,
  mergeOntologyLayers,
  type OntologyItemSource,
  type OntologyLayerDefinition,
  type OntologyLayerProperty,
  type ResolvedOntologyView,
} from "../domain/ontology-resolution.js";

interface GraphRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  ontology_id: string;
}

interface MemberVersionRow {
  id: string;
  public_id: string;
  layer: OntologyLayer;
  version: number;
  parent_family_id: string | null;
}

interface ChainLink {
  versionId: Id;
  familyId: Id;
  layer: OntologyLayer;
  version: number;
  publicId: string;
  parentFamilyId: Id | null;
}

interface EovRow {
  id: string;
  public_id: string;
  content_hash: string;
  resolved_view: unknown;
}

const SAMPLE_LIMIT = 5;
/**
 * One live-status set for every impact tally (entities included): deprecated
 * and rejected rows are no longer live knowledge, so they neither count as
 * affected nor block an upgrade. Merged entities are excluded separately.
 */
const LIVE_STATUSES = sql`status not in ('deprecated', 'rejected')`;

/**
 * EOV writer (§6.1). Every rebind locks the published member versions
 * (FOR SHARE), merges the family chain root -> leaf with the graph-local
 * definitions last, and writes EOV + members + binding + history + outbox on
 * the caller's transaction handle. Nothing here opens its own transaction.
 */
export class PostgresEovBindingRepository implements EovBindingRepository {
  constructor(
    private readonly trx: Transaction<Database>,
    private readonly outbox: OutboxWriter,
  ) {}

  async loadGraph(graphId: Id): Promise<BindingGraphContext | undefined> {
    const result = await sql<GraphRow>`
      select id, public_id, org_id, namespace_id, ontology_id
      from knowledge_graphs where id = ${graphId}
    `.execute(this.trx);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return {
      id: Number(row.id),
      publicId: row.public_id,
      orgId: Number(row.org_id),
      namespaceId: Number(row.namespace_id),
      ontologyId: Number(row.ontology_id),
    };
  }

  async lockGraph(graphId: Id): Promise<void> {
    await sql`select id from knowledge_graphs where id = ${graphId} for update`.execute(this.trx);
  }

  async listUnboundGraphIds(afterId: Id, limit: number): Promise<Id[]> {
    const result = await sql<{ id: string }>`
      select id from knowledge_graphs
      where ontology_binding_id is null and id > ${afterId}
      order by id limit ${limit}
    `.execute(this.trx);
    return result.rows.map((row) => Number(row.id));
  }

  async currentBinding(graphId: Id): Promise<Id | undefined> {
    const result = await sql<{ ontology_binding_id: string | null }>`
      select ontology_binding_id from knowledge_graphs where id = ${graphId}
    `.execute(this.trx);
    const row = result.rows[0];
    if (row === undefined || row.ontology_binding_id === null) return undefined;
    return Number(row.ontology_binding_id);
  }

  async currentView(graph: BindingGraphContext): Promise<StoredEov | undefined> {
    const result = await sql<EovRow>`
      select v.id, v.public_id, v.content_hash, v.resolved_view
      from knowledge_graphs g
      join ontology_effective_versions v on v.id = g.ontology_binding_id
      where g.id = ${graph.id}
    `.execute(this.trx);
    const row = result.rows[0];
    return row === undefined ? undefined : this.toStoredEov(row);
  }

  async prepareCandidate(graph: BindingGraphContext): Promise<EovCandidate> {
    const local = await sql<{ version: number; parent_family_id: string | null }>`
      select version, parent_family_id from ontologies where id = ${graph.ontologyId}
    `.execute(this.trx);
    const localRow = local.rows[0];
    if (localRow === undefined) {
      throw new AppError("not_found", 404, "graph ontology not found");
    }

    // Walk leaf -> root along parent_family_id, locking each family's published
    // version so a concurrent archive cannot slip between preview and commit.
    // A missing published version or a cycle fails closed: a silently truncated
    // chain would bind an EOV that drops inherited definitions.
    const chain: ChainLink[] = [];
    const visited = new Set<Id>();
    let familyId: Id | null =
      localRow.parent_family_id === null ? null : Number(localRow.parent_family_id);
    while (familyId !== null) {
      if (visited.has(familyId)) {
        throw new AppError("ontology_conflict", 422, "ontology family chain contains a cycle");
      }
      visited.add(familyId);
      const member = await sql<MemberVersionRow>`
        select id, public_id, layer, version, parent_family_id
        from ontologies
        where ontology_family_id = ${familyId} and status = 'published'
        for share
      `.execute(this.trx);
      const row = member.rows[0];
      if (row === undefined) {
        throw new AppError(
          "ontology_not_published",
          409,
          `ontology family ${familyId} has no published version`,
        );
      }
      chain.push({
        versionId: Number(row.id),
        familyId,
        layer: row.layer,
        version: row.version,
        publicId: row.public_id,
        parentFamilyId: row.parent_family_id === null ? null : Number(row.parent_family_id),
      });
      familyId = row.parent_family_id === null ? null : Number(row.parent_family_id);
    }
    chain.reverse();

    const layers: OntologyLayerDefinition[] = [];
    for (const link of chain) {
      layers.push(
        await this.loadLayer(link.versionId, {
          layer: link.layer,
          familyId: link.familyId,
          ontologyVersionId: link.versionId,
          version: link.version,
        }),
      );
    }
    // The graph-local layer is materialized into definitions, never members.
    layers.push(
      await this.loadLayer(graph.ontologyId, {
        layer: "customer",
        familyId: null,
        ontologyVersionId: graph.ontologyId,
        version: localRow.version,
      }),
    );

    const view = mergeOntologyLayers(layers);
    view.members = view.members.slice(0, chain.length);
    const contentHash = createHash("sha256").update(JSON.stringify(view)).digest("hex");
    const members: UpgradeCandidateMember[] = chain.map((link) => ({
      layer: link.layer,
      version: link.version,
      ontologyPublicId: link.publicId,
    }));
    return {
      resolvedView: view,
      contentHash,
      memberVersionIds: chain.map((link) => link.versionId),
      members,
    };
  }

  async insertEov(
    graph: BindingGraphContext,
    candidate: EovCandidate,
    actorId: Id | null,
  ): Promise<{ eovId: Id; eovPublicId: string }> {
    const result = await sql<{ id: string; public_id: string }>`
      insert into ontology_effective_versions (
        public_id, org_id, namespace_id, graph_id, content_hash, resolved_view, created_by
      )
      values (
        ${createId()}, ${graph.orgId}, ${graph.namespaceId}, ${graph.id},
        ${candidate.contentHash}, ${JSON.stringify(candidate.resolvedView)}::jsonb, ${actorId}
      )
      returning id, public_id
    `.execute(this.trx);
    const row = result.rows[0];
    if (row === undefined) {
      throw new AppError("conflict", 409, "effective ontology version insert failed");
    }
    const eovId = Number(row.id);
    for (const versionId of candidate.memberVersionIds) {
      await sql`
        insert into ontology_effective_version_members (effective_version_id, ontology_version_id)
        values (${eovId}, ${versionId})
      `.execute(this.trx);
    }
    return { eovId, eovPublicId: row.public_id };
  }

  async setBinding(graphId: Id, eovId: Id): Promise<void> {
    await sql`
      update knowledge_graphs set ontology_binding_id = ${eovId} where id = ${graphId}
    `.execute(this.trx);
  }

  async appendEvent(input: {
    graphId: Id;
    fromEovId: Id | null;
    toEovId: Id;
    changeKind: OntologyBindingChangeKind;
    actorId: Id | null;
    impact: Record<string, unknown> | null;
  }): Promise<Id> {
    const result = await sql<{ id: string }>`
      insert into graph_ontology_binding_events (
        graph_id, from_effective_version_id, to_effective_version_id,
        change_kind, actor_id, impact
      )
      values (
        ${input.graphId}, ${input.fromEovId}, ${input.toEovId},
        ${input.changeKind}, ${input.actorId},
        ${input.impact === null ? null : JSON.stringify(input.impact)}::jsonb
      )
      returning id
    `.execute(this.trx);
    const row = result.rows[0];
    if (row === undefined) {
      throw new AppError("conflict", 409, "binding event insert failed");
    }
    return Number(row.id);
  }

  async findEovByPublicId(graphId: Id, publicId: string): Promise<StoredEov | undefined> {
    const result = await sql<EovRow>`
      select id, public_id, content_hash, resolved_view
      from ontology_effective_versions
      where graph_id = ${graphId} and public_id = ${publicId}
    `.execute(this.trx);
    const row = result.rows[0];
    return row === undefined ? undefined : this.toStoredEov(row);
  }

  async everBound(graphId: Id, eovId: Id): Promise<boolean> {
    const result = await sql<{ present: boolean }>`
      select exists (
        select 1 from graph_ontology_binding_events
        where graph_id = ${graphId} and to_effective_version_id = ${eovId}
      ) as present
    `.execute(this.trx);
    return result.rows[0]?.present === true;
  }

  async impact(
    graph: BindingGraphContext,
    current: ResolvedOntologyView | undefined,
    candidate: ResolvedOntologyView,
  ): Promise<{ affected: UpgradeAffected; blockers: UpgradeBlocker[] }> {
    const ns = graph.namespaceId;
    const [entities, relations, facts, events] = await Promise.all([
      this.tally(sql`entities e where e.namespace_id = ${ns} and e.merged_into is null and ${LIVE_STATUSES}`, "e"),
      this.tally(sql`relations r where r.namespace_id = ${ns} and ${LIVE_STATUSES}`, "r"),
      this.tally(sql`facts f where f.namespace_id = ${ns} and ${LIVE_STATUSES}`, "f"),
      this.tally(sql`events ev where ev.namespace_id = ${ns} and ${LIVE_STATUSES}`, "ev"),
    ]);
    const affected: UpgradeAffected = {
      entityCount: entities.count,
      relationCount: relations.count,
      factCount: facts.count,
      eventCount: events.count,
      samples: {
        entities: entities.sample,
        relations: relations.sample,
        facts: facts.sample,
        events: events.sample,
      },
    };

    const blockers: UpgradeBlocker[] = [];
    const currentClasses = new Map((current?.classes ?? []).map((cls) => [cls.key, cls]));
    const candidateClassKeys = new Set(candidate.classes.map((cls) => cls.key));
    const candidateRelationKeys = new Set(candidate.relations.map((relation) => relation.key));
    const entityClassKey = sql`coalesce(e.class_key, lower(c.name))`;
    for (const cls of current?.classes ?? []) {
      if (candidateClassKeys.has(cls.key)) continue;
      const hit = await this.tally(
        sql`entities e join ontology_classes c on c.id = e.class_id
            where e.namespace_id = ${ns} and e.merged_into is null and ${LIVE_STATUSES}
              and ${entityClassKey} = ${cls.key}`,
        "e",
      );
      if (hit.count > 0) {
        blockers.push({ kind: "removed_class", key: cls.key, count: hit.count, sample: hit.sample });
      }
    }
    for (const relation of current?.relations ?? []) {
      if (candidateRelationKeys.has(relation.key)) continue;
      const hit = await this.tally(
        sql`relations r join ontology_relations tr on tr.id = r.relation_type_id
            where r.namespace_id = ${ns} and ${LIVE_STATUSES}
              and coalesce(r.relation_key, lower(tr.name)) = ${relation.key}`,
        "r",
      );
      if (hit.count > 0) {
        blockers.push({
          kind: "removed_relation",
          key: relation.key,
          count: hit.count,
          sample: hit.sample,
        });
      }
    }
    for (const cls of candidate.classes) {
      const previous = currentClasses.get(cls.key);
      for (const property of cls.properties) {
        if (!property.required) continue;
        const before = previous?.properties.find((item) => item.key === property.key);
        if (before !== undefined && before.required) continue;
        const hit = await this.tally(
          sql`entities e join ontology_classes c on c.id = e.class_id
              where e.namespace_id = ${ns} and e.merged_into is null and ${LIVE_STATUSES}
                and ${entityClassKey} = ${cls.key}
                and (e.properties->>${property.key} is null or e.properties->>${property.key} = '')`,
          "e",
        );
        if (hit.count > 0) {
          blockers.push({
            kind: "missing_required",
            key: `${cls.key}.${property.key}`,
            count: hit.count,
            sample: hit.sample,
          });
        }
      }
    }
    return { affected, blockers };
  }

  async commitRebind(
    graph: BindingGraphContext,
    candidate: EovCandidate,
    changeKind: OntologyBindingChangeKind,
    actorId: Id | null,
    impact: Record<string, unknown> | null,
  ): Promise<BindingChangeResult> {
    const fromEovId = (await this.currentBinding(graph.id)) ?? null;
    const { eovId, eovPublicId } = await this.insertEov(graph, candidate, actorId);
    await this.setBinding(graph.id, eovId);
    const bindingEventId = await this.appendEvent({
      graphId: graph.id,
      fromEovId,
      toEovId: eovId,
      changeKind,
      actorId,
      impact,
    });
    await this.emit(graph, eovId, candidate.contentHash, changeKind);
    return { eovId, eovPublicId, bindingEventId };
  }

  async commitRollback(
    graph: BindingGraphContext,
    target: StoredEov,
    actorId: Id | null,
    impact: Record<string, unknown> | null,
  ): Promise<BindingChangeResult> {
    const fromEovId = (await this.currentBinding(graph.id)) ?? null;
    await this.setBinding(graph.id, target.id);
    const bindingEventId = await this.appendEvent({
      graphId: graph.id,
      fromEovId,
      toEovId: target.id,
      changeKind: "rollback",
      actorId,
      impact,
    });
    await this.emit(graph, target.id, target.contentHash, "rollback");
    return { eovId: target.id, eovPublicId: target.publicId, bindingEventId };
  }

  async rebind(
    graph: BindingGraphContext,
    changeKind: "initial" | "local_change",
    actorId: Id | null,
  ): Promise<BindingChangeResult> {
    const candidate = await this.prepareCandidate(graph);
    return this.commitRebind(graph, candidate, changeKind, actorId, null);
  }

  /** One version's definitions as a merge layer; keys fall back to lower(name). */
  private async loadLayer(
    versionId: Id,
    source: OntologyItemSource,
  ): Promise<OntologyLayerDefinition> {
    const classes = await sql<{ id: string; name: string; description: string; key: string; parent_id: string | null }>`
      select id, name, description, coalesce(class_key, lower(name)) as key, parent_id
      from ontology_classes where ontology_id = ${versionId} order by id
    `.execute(this.trx);
    const properties = await sql<{
      class_id: string;
      name: string;
      key: string;
      type: OntologyPropertyType;
      required: boolean;
      enum_values: unknown[] | null;
      is_identifier: boolean;
    }>`
      select p.class_id, p.name, coalesce(p.property_key, lower(p.name)) as key,
             p.type, p.required, p.enum_values, p.is_identifier
      from ontology_properties p
      join ontology_classes c on c.id = p.class_id
      where c.ontology_id = ${versionId} order by p.id
    `.execute(this.trx);
    const relations = await sql<{
      name: string;
      key: string;
      subject_class_id: string | null;
      object_class_id: string | null;
      match_weight: string;
      excludes_matching: boolean;
    }>`
      select name, coalesce(relation_key, lower(name)) as key,
             subject_class_id, object_class_id, match_weight, excludes_matching
      from ontology_relations where ontology_id = ${versionId} order by id
    `.execute(this.trx);

    const keyByClassId = new Map(classes.rows.map((row) => [Number(row.id), row.key]));
    const propertiesByClass = new Map<number, OntologyLayerProperty[]>();
    for (const row of properties.rows) {
      const classId = Number(row.class_id);
      const list = propertiesByClass.get(classId) ?? [];
      list.push({
        key: row.key,
        name: row.name,
        type: row.type,
        required: row.required,
        enumValues: row.enum_values,
        isIdentifier: row.is_identifier,
      });
      propertiesByClass.set(classId, list);
    }
    const endpointKey = (id: string | null): string | null =>
      id === null ? null : keyByClassId.get(Number(id)) ?? null;
    // Parent links stay inside the declaring version; a dangling parent is a
    // conflict, never a silently dropped link.
    const parentKey = (row: { key: string; parent_id: string | null }): string | null => {
      if (row.parent_id === null) return null;
      const key = keyByClassId.get(Number(row.parent_id));
      if (key === undefined) {
        throw new AppError(
          "ontology_conflict",
          422,
          `class '${row.key}' references a parent outside its ontology version`,
        );
      }
      return key;
    };
    return {
      source,
      classes: classes.rows.map((row) => ({
        key: row.key,
        name: row.name,
        description: row.description,
        parentKey: parentKey(row),
        properties: propertiesByClass.get(Number(row.id)) ?? [],
      })),
      relations: relations.rows.map((row) => ({
        key: row.key,
        name: row.name,
        subjectClassKey: endpointKey(row.subject_class_id),
        objectClassKey: endpointKey(row.object_class_id),
        matchWeight: Number(row.match_weight),
        excludesMatching: row.excludes_matching,
      })),
    };
  }

  /** Count + first public ids in one pass; the window count survives LIMIT. */
  private async tally(
    fromWhere: RawBuilder<unknown>,
    alias: string,
  ): Promise<{ count: number; sample: string[] }> {
    const result = await sql<{ n: string; public_id: string }>`
      select count(*) over () as n, public_id
      from ${fromWhere}
      order by ${sql.ref(`${alias}.id`)}
      limit ${SAMPLE_LIMIT}
    `.execute(this.trx);
    return {
      count: Number(result.rows[0]?.n ?? 0),
      sample: result.rows.map((row) => row.public_id),
    };
  }

  private toStoredEov(row: EovRow): StoredEov {
    if (!isResolvedOntologyView(row.resolved_view)) {
      throw new AppError("internal_error", 500, "unsupported resolved ontology view");
    }
    return {
      id: Number(row.id),
      publicId: row.public_id,
      contentHash: row.content_hash,
      resolvedView: row.resolved_view,
    };
  }

  /** Same-transaction outbox event; payload carries ids/hash, never definitions. */
  private async emit(
    graph: BindingGraphContext,
    eovId: Id,
    contentHash: string,
    changeKind: OntologyBindingChangeKind,
  ): Promise<void> {
    const local = await sql<{ version: number }>`
      select version from ontologies where id = ${graph.ontologyId}
    `.execute(this.trx);
    const version = local.rows[0]?.version ?? 1;
    await this.outbox.append(this.trx, {
      event_id: createId(),
      event_type: "ontology.updated",
      event_version: 1,
      aggregate_type: "ontology",
      aggregate_id: String(graph.ontologyId),
      aggregate_version: version,
      org_id: String(graph.orgId),
      namespace_id: String(graph.namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: {
        ontology_id: String(graph.ontologyId),
        version,
        graph_id: String(graph.id),
        effective_ontology_version_id: String(eovId),
        change_kind: changeKind,
        content_hash: contentHash,
      },
    });
  }
}
