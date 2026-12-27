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
  EovGraphView,
  EovSourceLabel,
  EovViewMember,
  StoredEov,
  UpgradeAffected,
  UpgradeBlocker,
  UpgradeCandidateMember,
} from "../application/graph-binding-ports.js";
import type { OntologyBindingChangeKind } from "../domain/effective-ontology.js";
import type { OntologyLayer, OntologyPropertyType } from "../domain/ontology.js";
import {
  isDescendantOf,
  mergeOntologyLayers,
  normalizeResolvedOntologyView,
  type OntologyItemSource,
  type OntologyLayerDefinition,
  type OntologyLayerProperty,
  type ResolvedOntologyView,
} from "../domain/ontology-resolution.js";
import {
  entityRuleViolations,
  parseOntologyRule,
  type FactValidityNonOverlapRule,
  type OntologyLayerRule,
  type RelationCardinalityRule,
  type RuleSeverity,
} from "../domain/ontology-rules.js";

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

  async graphView(graph: BindingGraphContext): Promise<EovGraphView | undefined> {
    const result = await sql<EovRow & { created_at: Date }>`
      select v.id, v.public_id, v.content_hash, v.resolved_view, v.created_at
      from knowledge_graphs g
      join ontology_effective_versions v on v.id = g.ontology_binding_id
      where g.id = ${graph.id}
    `.execute(this.trx);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    const resolvedView = normalizeResolvedOntologyView(row.resolved_view);

    // Every source version referenced by the snapshot needs a public label.
    const versionIds = new Set<Id>(resolvedView.members.map((member) => member.ontologyVersionId));
    for (const cls of resolvedView.classes) {
      versionIds.add(cls.source.ontologyVersionId);
      for (const property of cls.properties) versionIds.add(property.source.ontologyVersionId);
    }
    for (const relation of resolvedView.relations) versionIds.add(relation.source.ontologyVersionId);
    for (const rule of resolvedView.rules) versionIds.add(rule.source.ontologyVersionId);
    const sourceLabels = new Map<Id, EovSourceLabel>();
    if (versionIds.size > 0) {
      const labels = await sql<{ id: string; public_id: string; family_public_id: string | null }>`
        select o.id, o.public_id, f.public_id as family_public_id
        from ontologies o
        left join ontology_families f on f.id = o.ontology_family_id
        where o.id = any(${[...versionIds]})
      `.execute(this.trx);
      for (const label of labels.rows) {
        sourceLabels.set(Number(label.id), {
          ontologyPublicId: label.public_id,
          familyPublicId: label.family_public_id,
        });
      }
    }
    const members: EovViewMember[] = resolvedView.members.map((member) => {
      const label = sourceLabels.get(member.ontologyVersionId);
      if (label === undefined) {
        throw new AppError("internal_error", 500, "ontology member version has no public id");
      }
      return {
        layer: member.layer,
        version: member.version,
        ontologyPublicId: label.ontologyPublicId,
        familyPublicId: label.familyPublicId,
      };
    });

    const history = await sql<{
      change_kind: OntologyBindingChangeKind;
      from_public_id: string | null;
      to_public_id: string;
      impact: Record<string, unknown> | null;
      created_at: Date;
    }>`
      select ev.change_kind, fv.public_id as from_public_id, tv.public_id as to_public_id,
             ev.impact, ev.created_at
      from graph_ontology_binding_events ev
      join ontology_effective_versions tv on tv.id = ev.to_effective_version_id
      left join ontology_effective_versions fv on fv.id = ev.from_effective_version_id
      where ev.graph_id = ${graph.id}
      order by ev.created_at desc, ev.id desc
    `.execute(this.trx);
    return {
      eovPublicId: row.public_id,
      contentHash: row.content_hash,
      createdAt: row.created_at,
      resolvedView,
      members,
      sourceLabels,
      history: history.rows.map((entry) => ({
        changeKind: entry.change_kind,
        fromEovPublicId: entry.from_public_id,
        toEovPublicId: entry.to_public_id,
        reason: typeof entry.impact?.["reason"] === "string" ? entry.impact["reason"] : null,
        createdAt: entry.created_at,
      })),
    };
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
    // A deprecated candidate class blocks while live entities still use its key.
    for (const cls of candidate.classes) {
      if (!cls.deprecated) continue;
      const hit = await this.tally(
        sql`entities e join ontology_classes c on c.id = e.class_id
            where e.namespace_id = ${ns} and e.merged_into is null and ${LIVE_STATUSES}
              and ${entityClassKey} = ${cls.key}`,
        "e",
      );
      if (hit.count > 0) {
        blockers.push({ kind: "deprecated_class_in_use", key: cls.key, count: hit.count, sample: hit.sample });
      }
    }
    blockers.push(...(await this.ruleBlockers(ns, candidate)));
    return { affected, blockers };
  }

  /**
   * Evaluates candidate error-severity rules against current live knowledge.
   * shortcut: loads live rows for an admin preview (not a hot path); push down
   * per-rule SQL aggregation if graphs grow large enough to make this costly.
   */
  private async ruleBlockers(ns: Id, candidate: ResolvedOntologyView): Promise<UpgradeBlocker[]> {
    const errorRules = candidate.rules.filter((rule) => rule.severity === "error");
    if (errorRules.length === 0) return [];
    const ruleById = new Map(errorRules.map((resolved) => [resolved.id, resolved]));
    const blockers: UpgradeBlocker[] = [];
    // One tally per (rule, object kind): min completeness samples subject
    // entities while max/unique sample edges, so they never share a bucket.
    const tallyByRule = new Map<string, { ruleId: Id; objectType: "entity" | "relation" | "fact"; count: number; sample: string[] }>();
    const record = (ruleId: Id, objectType: "entity" | "relation" | "fact", publicId: string): void => {
      const key = `${ruleId}:${objectType}`;
      const entry = tallyByRule.get(key) ?? { ruleId, objectType, count: 0, sample: [] };
      entry.count += 1;
      if (entry.sample.length < SAMPLE_LIMIT) entry.sample.push(publicId);
      tallyByRule.set(key, entry);
    };
    const inScope = (declared: string | undefined, actual: string | null): boolean =>
      declared === undefined || (actual !== null && isDescendantOf(candidate, actual, declared));

    const hasEntityRules = errorRules.some((r) => r.rule.kind !== "relation_cardinality" && r.rule.kind !== "fact_validity_non_overlap");
    if (hasEntityRules) {
      const rows = await sql<{ public_id: string; class_key: string; properties: Record<string, unknown> }>`
        select e.public_id, coalesce(e.class_key, lower(c.name)) as class_key, e.properties
        from entities e join ontology_classes c on c.id = e.class_id
        where e.namespace_id = ${ns} and e.merged_into is null and ${LIVE_STATUSES}
        order by e.id
      `.execute(this.trx);
      for (const row of rows.rows) {
        for (const violation of entityRuleViolations(errorRules, candidate, row.class_key, row.properties)) {
          if (violation.severity === "error") record(violation.ruleId, "entity", row.public_id);
        }
      }
    }

    const cardinalityRules = errorRules.filter((r) => r.rule.kind === "relation_cardinality");
    if (cardinalityRules.length > 0) {
      const rows = await sql<{ public_id: string; subject_id: string; object_id: string; relation_key: string; subject_class_key: string | null; object_class_key: string | null }>`
        select r.public_id, r.subject_id, r.object_id,
               coalesce(r.relation_key, lower(tr.name)) as relation_key,
               coalesce(se.class_key, lower(sc.name)) as subject_class_key,
               coalesce(oe.class_key, lower(oc.name)) as object_class_key
        from relations r
        join ontology_relations tr on tr.id = r.relation_type_id
        left join entities se on se.id = r.subject_id
        left join ontology_classes sc on sc.id = se.class_id
        left join entities oe on oe.id = r.object_id
        left join ontology_classes oc on oc.id = oe.class_id
        where r.namespace_id = ${ns} and r.status not in ('deprecated', 'rejected')
        order by r.id
      `.execute(this.trx);
      // min is graph completeness: it must see live subjects with zero edges,
      // which the edge grouping below can never surface.
      const needsSubjects = cardinalityRules.some((r) => (r.rule as RelationCardinalityRule).min !== undefined);
      const subjects = needsSubjects
        ? await sql<{ id: string; public_id: string; class_key: string }>`
            select e.id, e.public_id, coalesce(e.class_key, lower(c.name)) as class_key
            from entities e join ontology_classes c on c.id = e.class_id
            where e.namespace_id = ${ns} and e.merged_into is null and ${LIVE_STATUSES}
            order by e.id
          `.execute(this.trx)
        : undefined;
      for (const resolved of cardinalityRules) {
        const rule = resolved.rule as RelationCardinalityRule;
        const matching = rows.rows.filter((row) =>
          row.relation_key === rule.relation_key
          && inScope(rule.subject_class_key, row.subject_class_key)
          && inScope(rule.object_class_key, row.object_class_key),
        );
        const bySubject = new Map<string, typeof matching>();
        for (const row of matching) {
          const list = bySubject.get(row.subject_id) ?? [];
          list.push(row);
          bySubject.set(row.subject_id, list);
        }
        const violating = new Set<string>();
        for (const [, edges] of bySubject) {
          if (rule.max !== undefined && edges.length > rule.max) edges.forEach((e) => violating.add(e.public_id));
          if (rule.unique === true) {
            const seen = new Map<string, number>();
            for (const edge of edges) {
              const triple = `${edge.subject_id}:${edge.object_id}`;
              seen.set(triple, (seen.get(triple) ?? 0) + 1);
            }
            for (const edge of edges) {
              if ((seen.get(`${edge.subject_id}:${edge.object_id}`) ?? 0) > 1) violating.add(edge.public_id);
            }
          }
        }
        for (const publicId of violating) record(resolved.id, "relation", publicId);
        if (rule.min !== undefined && subjects !== undefined) {
          // Scope: the rule's subject class, else the relation's declared
          // subject class, else every live entity (descendants included).
          const declared = rule.subject_class_key
            ?? candidate.relations.find((relation) => relation.key === rule.relation_key)?.subjectClassKey
            ?? null;
          for (const subject of subjects.rows) {
            if (declared !== null && !isDescendantOf(candidate, subject.class_key, declared)) continue;
            if ((bySubject.get(subject.id) ?? []).length < rule.min) record(resolved.id, "entity", subject.public_id);
          }
        }
      }
    }

    const overlapRules = errorRules.filter((r) => r.rule.kind === "fact_validity_non_overlap");
    if (overlapRules.length > 0) {
      const rows = await sql<{ public_id: string; subject_id: string; predicate: string; valid_from: Date; valid_to: Date | null; subject_class_key: string }>`
        select f.public_id, f.subject_id, f.predicate, f.valid_from, f.valid_to,
               coalesce(e.class_key, lower(c.name)) as subject_class_key
        from facts f
        join entities e on e.id = f.subject_id
        join ontology_classes c on c.id = e.class_id
        where f.namespace_id = ${ns} and f.status not in ('deprecated', 'rejected')
        order by f.id
      `.execute(this.trx);
      for (const resolved of overlapRules) {
        const rule = resolved.rule as FactValidityNonOverlapRule;
        const matching = rows.rows.filter((row) =>
          inScope(rule.class_key, row.subject_class_key)
          && (rule.property_key === undefined || row.predicate === rule.property_key),
        );
        const bySubjectPredicate = new Map<string, typeof matching>();
        for (const row of matching) {
          const key = `${row.subject_id}:${row.predicate}`;
          const list = bySubjectPredicate.get(key) ?? [];
          list.push(row);
          bySubjectPredicate.set(key, list);
        }
        const violating = new Set<string>();
        for (const [, facts] of bySubjectPredicate) {
          for (let i = 0; i < facts.length; i += 1) {
            for (let j = i + 1; j < facts.length; j += 1) {
              const a = facts[i]!;
              const b = facts[j]!;
              // Half-open [valid_from, valid_to); null valid_to = infinity.
              const aEnd = a.valid_to === null ? Infinity : a.valid_to.getTime();
              const bEnd = b.valid_to === null ? Infinity : b.valid_to.getTime();
              if (a.valid_from.getTime() < bEnd && b.valid_from.getTime() < aEnd) {
                violating.add(a.public_id);
                violating.add(b.public_id);
              }
            }
          }
        }
        for (const publicId of violating) record(resolved.id, "fact", publicId);
      }
    }

    for (const entry of tallyByRule.values()) {
      const resolved = ruleById.get(entry.ruleId)!;
      blockers.push({
        kind: "rule_violation",
        key: String(entry.ruleId),
        count: entry.count,
        sample: entry.sample,
        rule_id: entry.ruleId,
        rule_kind: resolved.rule.kind,
        object_type: entry.objectType,
      });
    }
    return blockers;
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
  async loadLayer(
    versionId: Id,
    source: OntologyItemSource,
  ): Promise<OntologyLayerDefinition> {
    const classes = await sql<{ id: string; name: string; description: string; key: string; parent_id: string | null; parent_key: string | null; deprecated: boolean }>`
      select c.id, c.name, c.description, coalesce(c.class_key, lower(c.name)) as key,
             c.parent_id, coalesce(p.class_key, lower(p.name)) as parent_key, c.deprecated
      from ontology_classes c
      left join ontology_classes p on p.id = c.parent_id
      where c.ontology_id = ${versionId} order by c.id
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
      subject_class_key: string | null;
      object_class_key: string | null;
      match_weight: string;
      excludes_matching: boolean;
    }>`
      select r.name, coalesce(r.relation_key, lower(r.name)) as key,
             coalesce(sc.class_key, lower(sc.name)) as subject_class_key,
             coalesce(oc.class_key, lower(oc.name)) as object_class_key,
             r.match_weight, r.excludes_matching
      from ontology_relations r
      left join ontology_classes sc on sc.id = r.subject_class_id
      left join ontology_classes oc on oc.id = r.object_class_id
      where r.ontology_id = ${versionId} order by r.id
    `.execute(this.trx);
    // New rules write only expr_json; the legacy expr text column is never read.
    const rules = await sql<{ id: string; severity: RuleSeverity; expr_json: unknown }>`
      select id, severity, expr_json from ontology_rules
      where ontology_id = ${versionId} and expr_json is not null order by id
    `.execute(this.trx);
    const layerRules: OntologyLayerRule[] = rules.rows.map((row) => ({
      id: Number(row.id),
      severity: row.severity,
      rule: parseOntologyRule(row.expr_json),
    }));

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
    // Parent/endpoint links resolve by logical key of the referenced row, which
    // may live in an ancestor version (inherited class). A dangling reference
    // is a conflict, never a silently dropped link.
    const parentKey = (row: { key: string; parent_id: string | null; parent_key: string | null }): string | null => {
      if (row.parent_id === null) return null;
      if (row.parent_key === null) {
        throw new AppError(
          "ontology_conflict",
          422,
          `class '${row.key}' references a missing parent class`,
        );
      }
      return row.parent_key;
    };
    return {
      source,
      classes: classes.rows.map((row) => ({
        key: row.key,
        name: row.name,
        description: row.description,
        parentKey: parentKey(row),
        properties: propertiesByClass.get(Number(row.id)) ?? [],
        deprecated: row.deprecated,
      })),
      relations: relations.rows.map((row) => ({
        key: row.key,
        name: row.name,
        subjectClassKey: row.subject_class_key,
        objectClassKey: row.object_class_key,
        matchWeight: Number(row.match_weight),
        excludesMatching: row.excludes_matching,
      })),
      rules: layerRules,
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
    return {
      id: Number(row.id),
      publicId: row.public_id,
      contentHash: row.content_hash,
      resolvedView: normalizeResolvedOntologyView(row.resolved_view),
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
