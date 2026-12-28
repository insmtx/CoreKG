import type {
  GraphImportBulkResponse,
  GraphImportItem,
  GraphImportPreviewItem,
  GraphImportPreviewResponse,
} from "@corekg/contracts";
import { AppError, type ImportModelGateway } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Entity } from "../domain/entity.js";
import {
  canonicalTripleKey,
  graphImportPrompt,
  parseGraphExtraction,
  validateGraphImportItem,
  type GraphImportResolved,
} from "../domain/graph-import.js";
import type { OntologyClass, OntologyRelation } from "../domain/ontology.js";
import { descendantClassKeys, effectiveProperties, type ResolvedOntologyView } from "../domain/ontology-resolution.js";
import { entityRuleViolations, relationRuleApplies, relationRuleViolations } from "../domain/ontology-rules.js";
import type { BindingGraphContext } from "./graph-binding-ports.js";
import type { GraphScope, GraphTransactions } from "./graph-ports.js";
import { requireGraph } from "./graph-service.js";

export interface GraphImportServiceDeps {
  transactions: GraphTransactions;
  gateway: ImportModelGateway;
  now?: () => Date;
}

interface GraphImportCatalog {
  namespaceId: Id;
  eovId: Id;
  /** The bound snapshot; validation shares its ancestry/property semantics. */
  view: ResolvedOntologyView;
  classes: OntologyClass[];
  relations: OntologyRelation[];
  classKeyById: Map<Id, string>;
  relationKeyById: Map<Id, string>;
}

interface EvaluatedItem {
  item: GraphImportItem;
  status: "ready" | "duplicate" | "invalid";
  reason: string | undefined;
  resolved: GraphImportResolved | undefined;
}

export class GraphImportService {
  private readonly now: () => Date;

  constructor(private readonly deps: GraphImportServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async preview(input: {
    orgId: Id;
    graphPublicId: string;
    text: string;
  }): Promise<GraphImportPreviewResponse> {
    const catalog = await this.deps.transactions.run(async (scope) => {
      const graph = await requireGraph(scope.graphs, input.orgId, input.graphPublicId);
      return this.loadCatalog(scope, graph);
    });
    const result = await this.deps.gateway.chat({
      orgId: input.orgId,
      scene: "qa",
      messages: [
        { role: "system", content: graphImportPrompt(catalog.classes, catalog.relations) },
        { role: "user", content: input.text },
      ],
      temperature: 0,
      maxTokens: 4000,
    });
    const drafts = parseGraphExtraction(result.content);
    if (drafts.length === 0) {
      throw new AppError("invalid_argument", 400, "graph_import_empty");
    }
    const evaluated = await this.deps.transactions.run((scope) =>
      this.evaluate(scope, catalog, drafts),
    );
    const items: GraphImportPreviewItem[] = evaluated.map((entry) =>
      entry.reason === undefined
        ? { ...entry.item, status: entry.status }
        : { ...entry.item, status: entry.status, reason: entry.reason },
    );
    return { items, total: items.length };
  }

  bulkCreate(input: {
    orgId: Id;
    graphPublicId: string;
    actorId: Id;
    items: GraphImportItem[];
  }): Promise<GraphImportBulkResponse> {
    return this.deps.transactions.run(async (scope) => {
      const graph = await requireGraph(scope.graphs, input.orgId, input.graphPublicId);
      const catalog = await this.loadCatalog(scope, graph);
      const evaluated = await this.evaluate(scope, catalog, input.items);
      for (const entry of evaluated) {
        if (entry.status === "invalid") {
          throw new AppError(
            "invalid_argument",
            400,
            entry.reason ?? "graph_import_field_invalid",
          );
        }
        if (entry.status === "duplicate") {
          throw new AppError("conflict", 409, entry.reason ?? "graph_relation_exists");
        }
      }

      const entityCache = new Map<string, Entity>();
      const findOrCreateEntity = async (
        classId: Id,
        canonicalName: string,
        normalizedName: string,
      ): Promise<{ entity: Entity; created: boolean }> => {
        const key = `${classId}\0${normalizedName}`;
        const cached = entityCache.get(key);
        if (cached !== undefined) {
          return { entity: cached, created: false };
        }
        const existing = await scope.entities.findByNaturalKey({
          namespaceId: graph.namespaceId,
          classId,
          normalizedName,
        });
        if (existing !== undefined) {
          entityCache.set(key, existing);
          return { entity: existing, created: false };
        }
        const inserted = await scope.entities.insert({
          orgId: graph.orgId,
          namespaceId: graph.namespaceId,
          classId,
          classKey: catalog.classKeyById.get(classId) ?? "",
          effectiveOntologyVersionId: catalog.eovId,
          canonicalName,
          normalizedName,
          properties: {},
          visibility: "space",
          confidence: null,
          createdBy: input.actorId,
          status: "published",
        });
        entityCache.set(key, inserted);
        return { entity: inserted, created: true };
      };

      const nodeIds = new Set<string>();
      for (const entry of evaluated) {
        const resolved = entry.resolved;
        if (resolved === undefined) {
          continue;
        }
        const subject = await findOrCreateEntity(
          resolved.subjectClassId,
          resolved.item.subject,
          resolved.subjectNormalized,
        );
        const object = await findOrCreateEntity(
          resolved.objectClassId,
          resolved.item.object,
          resolved.objectNormalized,
        );
        if (subject.created) {
          nodeIds.add(subject.entity.publicId);
        }
        if (object.created) {
          nodeIds.add(object.entity.publicId);
        }
        const relationKey = catalog.relationKeyById.get(resolved.relationTypeId) ?? "";
        // Shared cardinality gate: scope.ontologies is transaction-bound, so
        // edges inserted earlier in this batch already count toward the limit.
        const subjectClassKey = catalog.classKeyById.get(resolved.subjectClassId) ?? null;
        const objectClassKey = catalog.classKeyById.get(resolved.objectClassId) ?? null;
        for (const resolvedRule of catalog.view.rules) {
          const rule = resolvedRule.rule;
          if (rule.kind !== "relation_cardinality" || rule.relation_key !== relationKey) continue;
          if (!relationRuleApplies(catalog.view, rule, subjectClassKey, objectClassKey)) continue;
          const facts = await scope.ontologies.relationCardinalityFacts({
            namespaceId: graph.namespaceId,
            relationKey,
            subjectId: subject.entity.id,
            objectId: object.entity.id,
            ...(rule.subject_class_key === undefined ? {} : { subjectClassKeys: descendantClassKeys(catalog.view, rule.subject_class_key) }),
            ...(rule.object_class_key === undefined ? {} : { objectClassKeys: descendantClassKeys(catalog.view, rule.object_class_key) }),
          });
          const errors = relationRuleViolations([resolvedRule], relationKey, facts).filter(
            (violation) => violation.severity === "error",
          );
          if (errors.length > 0) {
            throw new AppError("graph_import_rule_violation", 422, "graph import rule violation", {
              violations: errors.map((violation) => ({
                rule_id: violation.ruleId,
                rule_kind: violation.ruleKind,
                message: violation.message,
                field: violation.field,
                object: { type: violation.objectType },
              })),
            });
          }
        }
        await scope.relations.insert({
          orgId: graph.orgId,
          namespaceId: graph.namespaceId,
          subjectId: subject.entity.id,
          relationTypeId: resolved.relationTypeId,
          relationKey,
          effectiveOntologyVersionId: catalog.eovId,
          objectId: object.entity.id,
          properties: {},
          validFrom: this.now(),
          validTo: null,
          visibility: "space",
          confidence: null,
          createdBy: input.actorId,
          status: "published",
        });
      }
      return { created: input.items.length, node_ids: [...nodeIds] };
    });
  }

  /**
   * Catalog from the graph's currently bound EOV (§6.1): resolved classes and
   * relations are mapped back to their member-version row ids so writes stamp
   * the same logical keys + EOV as the single-object write paths.
   */
  private async loadCatalog(
    scope: GraphScope,
    graph: BindingGraphContext,
  ): Promise<GraphImportCatalog> {
    const stored = await scope.binding.currentView(graph);
    if (stored === undefined) {
      throw new AppError("not_found", 404, "graph has no ontology binding");
    }
    const view = stored.resolvedView;
    const classes: OntologyClass[] = [];
    const classIdByKey = new Map<string, Id>();
    const classKeyById = new Map<Id, string>();
    // Every bound definition must map back to a member row; a missing row is a
    // conflict, never a silently dropped catalog entry.
    for (const cls of view.classes) {
      const id = await scope.ontologies.classIdByKey(cls.source.ontologyVersionId, cls.key);
      if (id === undefined) {
        throw new AppError("ontology_conflict", 422, `bound class '${cls.key}' has no ontology row`);
      }
      classIdByKey.set(cls.key, id);
      classKeyById.set(id, cls.key);
    }
    for (const cls of view.classes) {
      const id = classIdByKey.get(cls.key)!;
      classes.push({
        id,
        ontologyId: cls.source.ontologyVersionId,
        parentId: cls.parentKey === null ? null : classIdByKey.get(cls.parentKey) ?? null,
        name: cls.name,
        description: cls.description,
        classKey: cls.key,
      });
    }
    const relations: OntologyRelation[] = [];
    const relationKeyById = new Map<Id, string>();
    const endpointId = (key: string | null): Id | null => {
      if (key === null) return null;
      const id = classIdByKey.get(key);
      if (id === undefined) {
        throw new AppError("ontology_conflict", 422, `relation endpoint '${key}' has no ontology row`);
      }
      return id;
    };
    for (const relation of view.relations) {
      const id = await scope.ontologies.relationIdByKey(
        relation.source.ontologyVersionId,
        relation.key,
      );
      if (id === undefined) {
        throw new AppError(
          "ontology_conflict",
          422,
          `bound relation '${relation.key}' has no ontology row`,
        );
      }
      relationKeyById.set(id, relation.key);
      relations.push({
        id,
        ontologyId: relation.source.ontologyVersionId,
        name: relation.name,
        subjectClassId: endpointId(relation.subjectClassKey),
        objectClassId: endpointId(relation.objectClassKey),
        relationKey: relation.key,
      });
    }
    return {
      namespaceId: graph.namespaceId,
      eovId: stored.id,
      view,
      classes,
      relations,
      classKeyById,
      relationKeyById,
    };
  }

  private async evaluate(
    scope: GraphScope,
    catalog: GraphImportCatalog,
    items: GraphImportItem[],
  ): Promise<EvaluatedItem[]> {
    const seen = new Set<string>();
    const evaluated: EvaluatedItem[] = [];
    for (const draft of items) {
      const basic = validateGraphImportItem(draft, catalog.classes, catalog.relations);
      if (!basic.ok) {
        evaluated.push({
          item: basic.item,
          status: "invalid",
          reason: basic.reason,
          resolved: undefined,
        });
        continue;
      }
      const resolved = basic.resolved;
      const [subject, object] = await Promise.all([
        scope.entities.findByNaturalKey({
          namespaceId: catalog.namespaceId,
          classId: resolved.subjectClassId,
          normalizedName: resolved.subjectNormalized,
        }),
        scope.entities.findByNaturalKey({
          namespaceId: catalog.namespaceId,
          classId: resolved.objectClassId,
          normalizedName: resolved.objectNormalized,
        }),
      ]);
      // New entities are created with empty properties, so a class carrying
      // required properties (inherited included, nearest-wins) cannot be
      // imported — the same bound-EOV rule the single-object write path applies.
      const missingRequired = (classId: Id, existing: Entity | undefined): boolean => {
        if (existing !== undefined) return false;
        const classKey = catalog.classKeyById.get(classId);
        return (
          classKey !== undefined &&
          effectiveProperties(catalog.view, classKey).some((property) => property.required)
        );
      };
      if (
        missingRequired(resolved.subjectClassId, subject) ||
        missingRequired(resolved.objectClassId, object)
      ) {
        evaluated.push({
          item: resolved.item,
          status: "invalid",
          reason: "graph_import_missing_required",
          resolved: undefined,
        });
        continue;
      }
      // New entities carry empty properties; error-severity rules that fire on
      // empty values (e.g. conditional_required absent) block the import just
      // like the single-object write gate.
      const ruleBlocked = (classId: Id, existing: Entity | undefined): boolean => {
        if (existing !== undefined || catalog.view.rules.length === 0) return false;
        const classKey = catalog.classKeyById.get(classId);
        if (classKey === undefined) return false;
        return entityRuleViolations(catalog.view.rules, catalog.view, classKey, {}).some(
          (violation) => violation.severity === "error",
        );
      };
      if (ruleBlocked(resolved.subjectClassId, subject) || ruleBlocked(resolved.objectClassId, object)) {
        evaluated.push({
          item: resolved.item,
          status: "invalid",
          reason: "graph_import_rule_violation",
          resolved: undefined,
        });
        continue;
      }
      const key = canonicalTripleKey(resolved);
      const batchDuplicate = seen.has(key);
      seen.add(key);
      let duplicate = batchDuplicate;
      if (!duplicate && subject !== undefined && object !== undefined) {
        duplicate = await scope.relations.existsTriple({
          namespaceId: catalog.namespaceId,
          relationTypeId: resolved.relationTypeId,
          subjectId: subject.id,
          objectId: object.id,
        });
      }
      if (duplicate) {
        evaluated.push({
          item: resolved.item,
          status: "duplicate",
          reason: "graph_relation_exists",
          resolved,
        });
      } else {
        evaluated.push({
          item: resolved.item,
          status: "ready",
          reason: undefined,
          resolved,
        });
      }
    }
    return evaluated;
  }
}
