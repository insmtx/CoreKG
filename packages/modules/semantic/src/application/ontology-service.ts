import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { FactValue } from "../domain/fact.js";
import {
  classAncestryKeys,
  descendantClassKeys,
  effectiveProperties,
  isDescendantOf,
  type ResolvedClass,
  type ResolvedOntologyView,
  type ResolvedRelation,
} from "../domain/ontology-resolution.js";
import {
  entityRuleViolations,
  factRuleViolations,
  relationRuleApplies,
  relationRuleViolations,
  type RuleViolation,
} from "../domain/ontology-rules.js";
import type { GraphRepository } from "./graph-ports.js";
import type { EffectiveOntologyView, OntologyResolverPort } from "./ontology-resolver.js";
import type {
  ClassRef,
  FactPropertyRef,
  OntologyPort,
  OntologyRepository,
  OntologySummary,
  RelationTypeRef,
  ValidationError,
  ValidationResult,
} from "./ports.js";

/**
 * Ontology lookups and validation for knowledge writes (§6.1). Everything
 * resolves through the namespace's currently bound EOV by logical key: a
 * display name or an internal row id is only an entry point, never the
 * identity. Parent publishes cannot change resolution until the graph
 * explicitly accepts an upgrade.
 */
export class OntologyService implements OntologyPort {
  constructor(
    private readonly repo: OntologyRepository,
    private readonly resolver: OntologyResolverPort,
    private readonly graphs: GraphRepository,
  ) {}

  async resolveClass(
    namespaceId: Id,
    ref: { name?: string; classId?: Id },
  ): Promise<ClassRef | undefined> {
    const { view } = await this.effective(namespaceId);
    let cls: ResolvedClass | undefined;
    if (ref.classId !== undefined) {
      const key = await this.repo.classKeyById(ref.classId);
      cls = key === undefined ? undefined : view.resolvedView.classes.find((c) => c.key === key);
    } else if (ref.name !== undefined) {
      // Display name first, then the exact logical key (Task 3.1 class patch).
      cls =
        view.resolvedView.classes.find((c) => c.name === ref.name) ??
        view.resolvedView.classes.find((c) => c.key === ref.name);
    }
    if (cls === undefined) return undefined;
    const classId = await this.repo.classIdByKey(cls.source.ontologyVersionId, cls.key);
    if (classId === undefined) return undefined;
    return { classId, classKey: cls.key, eovId: view.eovId };
  }

  async resolveRelationType(
    namespaceId: Id,
    ref: { name?: string; relationTypeId?: Id },
  ): Promise<RelationTypeRef | undefined> {
    const { view } = await this.effective(namespaceId);
    let relation: ResolvedRelation | undefined;
    if (ref.relationTypeId !== undefined) {
      const key = await this.repo.relationKeyById(ref.relationTypeId);
      relation =
        key === undefined
          ? undefined
          : view.resolvedView.relations.find((r) => r.key === key);
    } else if (ref.name !== undefined) {
      relation = view.resolvedView.relations.find((r) => r.name === ref.name);
    }
    if (relation === undefined) return undefined;
    const relationTypeId = await this.repo.relationIdByKey(
      relation.source.ontologyVersionId,
      relation.key,
    );
    if (relationTypeId === undefined) return undefined;
    return {
      relationTypeId,
      relationKey: relation.key,
      eovId: view.eovId,
      subjectClassKey: relation.subjectClassKey,
      objectClassKey: relation.objectClassKey,
    };
  }

  async validateEntity(input: {
    namespaceId: Id;
    classKey: string;
    properties: Record<string, unknown>;
    entityId?: Id;
  }): Promise<ValidationResult> {
    const { graphId, view } = await this.effective(input.namespaceId);
    const structural = await this.resolver.validateClassValue({
      graphId,
      classKey: input.classKey,
      properties: input.properties,
    });
    if (!structural.ok) return structural;
    const violations = entityRuleViolations(
      view.resolvedView.rules,
      view.resolvedView,
      input.classKey,
      input.properties,
    );
    return ruleResult(violations);
  }

  async validateRelation(input: {
    namespaceId: Id;
    relationKey: string;
    subjectClassKey: string | null;
    objectClassKey: string | null;
    subjectId?: Id;
    objectId?: Id;
    validFrom?: Date;
    validTo?: Date | null;
    excludeRelationId?: Id;
  }): Promise<ValidationResult> {
    const { view } = await this.effective(input.namespaceId);
    const relation = view.resolvedView.relations.find((r) => r.key === input.relationKey);
    if (relation === undefined) {
      return fail("unknown_class", "relation_type");
    }
    const errors: ValidationError[] = [];
    // A declared endpoint accepts that class or any descendant; null accepts any.
    const endpointMatches = (declared: string | null, actual: string | null): boolean =>
      declared === null || (actual !== null && isDescendantOf(view.resolvedView, actual, declared));
    if (!endpointMatches(relation.subjectClassKey, input.subjectClassKey)) {
      errors.push({ code: "class_mismatch", field: "subject" });
    }
    if (!endpointMatches(relation.objectClassKey, input.objectClassKey)) {
      errors.push({ code: "class_mismatch", field: "object" });
    }
    if (errors.length > 0) return { ok: false, errors };
    // Cardinality rules need the concrete subject/object to count live edges.
    if (input.subjectId === undefined || input.objectId === undefined) return OK;
    const violations: RuleViolation[] = [];
    for (const resolved of view.resolvedView.rules) {
      const rule = resolved.rule;
      if (rule.kind !== "relation_cardinality" || rule.relation_key !== input.relationKey) continue;
      // A rule only governs edges whose endpoints fall in its class scope.
      if (!relationRuleApplies(view.resolvedView, rule, input.subjectClassKey, input.objectClassKey)) continue;
      const facts = await this.repo.relationCardinalityFacts({
        namespaceId: input.namespaceId,
        relationKey: input.relationKey,
        subjectId: input.subjectId,
        objectId: input.objectId,
        ...(rule.subject_class_key === undefined ? {} : { subjectClassKeys: descendantClassKeys(view.resolvedView, rule.subject_class_key) }),
        ...(rule.object_class_key === undefined ? {} : { objectClassKeys: descendantClassKeys(view.resolvedView, rule.object_class_key) }),
        ...(input.excludeRelationId === undefined ? {} : { excludeRelationId: input.excludeRelationId }),
      });
      violations.push(...relationRuleViolations([resolved], input.relationKey, facts));
    }
    return ruleResult(violations);
  }

  async validateFact(input: {
    namespaceId: Id;
    subjectClassKey: string;
    predicate: string;
    value: FactValue;
    subjectId?: Id;
    validFrom?: Date;
    validTo?: Date | null;
    excludeFactId?: Id;
  }): Promise<ValidationResult> {
    const { view } = await this.effective(input.namespaceId);
    const cls = view.resolvedView.classes.find((c) => c.key === input.subjectClassKey);
    if (cls === undefined) {
      return fail("unknown_class", "subject_class");
    }
    const property = effectiveProperties(view.resolvedView, input.subjectClassKey).find(
      (candidate) => candidate.key === input.predicate || candidate.name === input.predicate,
    );
    if (property === undefined) {
      return fail("unknown_property", "predicate");
    }
    if (property.type !== input.value.type) {
      return fail("type_mismatch", "value");
    }
    if (input.subjectId === undefined || input.validFrom === undefined) return OK;
    const overlapExists = await this.repo.factOverlapExists({
      namespaceId: input.namespaceId,
      subjectId: input.subjectId,
      predicate: property.key,
      validFrom: input.validFrom,
      validTo: input.validTo ?? null,
      ...(input.excludeFactId === undefined ? {} : { excludeFactId: input.excludeFactId }),
    });
    const violations = factRuleViolations(
      view.resolvedView.rules,
      view.resolvedView,
      input.subjectClassKey,
      property.key,
      overlapExists,
    );
    return ruleResult(violations);
  }

  async resolveFactProperty(
    namespaceId: Id,
    subjectClassKey: string,
    predicate: string,
  ): Promise<FactPropertyRef | undefined> {
    const { view } = await this.effective(namespaceId);
    const resolved = view.resolvedView;
    const property = effectiveProperties(resolved, subjectClassKey).find(
      (candidate) => candidate.key === predicate || candidate.name === predicate,
    );
    if (property === undefined) return undefined;
    // The property row lives on the nearest ancestor declaring it, inside the
    // version that last (re)declared it — both recorded in the snapshot.
    const declaringKey = classAncestryKeys(resolved, subjectClassKey).find((key) =>
      resolved.classes
        .find((cls) => cls.key === key)
        ?.properties.some((candidate) => candidate.key === property.key),
    );
    if (declaringKey === undefined) return undefined;
    const propertyId = await this.repo.propertyIdByKey(
      property.source.ontologyVersionId,
      declaringKey,
      property.key,
    );
    if (propertyId === undefined) return undefined;
    return { propertyId, propertyKey: property.key, eovId: view.eovId };
  }

  async boundEovId(namespaceId: Id): Promise<Id> {
    return (await this.effective(namespaceId)).view.eovId;
  }

  async effectiveView(namespaceId: Id): Promise<ResolvedOntologyView | undefined> {
    const graph = await this.graphs.findByNamespaceId(namespaceId);
    if (graph === undefined) return undefined;
    try {
      return (await this.resolver.resolveEffective(graph.id)).resolvedView;
    } catch (error) {
      if (error instanceof AppError && error.code === "not_found") return undefined;
      throw error;
    }
  }

  list(
    orgId: Id,
    layer: "platform" | "industry" | "customer" | undefined,
  ): Promise<OntologySummary[]> {
    return this.repo.list(orgId, layer);
  }

  /** The namespace's graph and its current binding; both fail closed with 404. */
  private async effective(namespaceId: Id): Promise<{ graphId: Id; view: EffectiveOntologyView }> {
    const graph = await this.graphs.findByNamespaceId(namespaceId);
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    return { graphId: graph.id, view: await this.resolver.resolveEffective(graph.id) };
  }
}

const OK: ValidationResult = { ok: true, errors: [] };

function fail(code: ValidationError["code"], field: string): ValidationResult {
  return { ok: false, errors: [{ code, field }] };
}

/** Error-severity rule violations block writes; warnings are advisory only. */
function ruleResult(violations: RuleViolation[]): ValidationResult {
  const errors = violations
    .filter((violation) => violation.severity === "error")
    .map((violation) => ({
      code: "ontology_rule_violation" as const,
      field: violation.field,
      ruleId: violation.ruleId,
      ruleKind: violation.ruleKind,
      message: violation.message,
      objectType: violation.objectType,
    }));
  return errors.length === 0 ? OK : { ok: false, errors };
}
