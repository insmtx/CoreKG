import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { FactValue } from "../domain/fact.js";
import type { ResolvedClass, ResolvedRelation } from "../domain/ontology-resolution.js";
import type { GraphRepository } from "./graph-ports.js";
import type { EffectiveOntologyView, OntologyResolverPort } from "./ontology-resolver.js";
import type {
  ClassRef,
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
      cls = view.resolvedView.classes.find((c) => c.name === ref.name);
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
  }): Promise<ValidationResult> {
    const { graphId } = await this.effective(input.namespaceId);
    return this.resolver.validateClassValue({
      graphId,
      classKey: input.classKey,
      properties: input.properties,
    });
  }

  async validateRelation(input: {
    namespaceId: Id;
    relationKey: string;
    subjectClassKey: string | null;
    objectClassKey: string | null;
  }): Promise<ValidationResult> {
    const { view } = await this.effective(input.namespaceId);
    const relation = view.resolvedView.relations.find((r) => r.key === input.relationKey);
    if (relation === undefined) {
      return fail("unknown_class", "relation_type");
    }
    const errors: ValidationError[] = [];
    // Exact logical-key match; a null endpoint accepts any class.
    if (relation.subjectClassKey !== null && relation.subjectClassKey !== input.subjectClassKey) {
      errors.push({ code: "class_mismatch", field: "subject" });
    }
    if (relation.objectClassKey !== null && relation.objectClassKey !== input.objectClassKey) {
      errors.push({ code: "class_mismatch", field: "object" });
    }
    return errors.length === 0 ? OK : { ok: false, errors };
  }

  async validateFact(input: {
    namespaceId: Id;
    subjectClassKey: string;
    predicate: string;
    value: FactValue;
  }): Promise<ValidationResult> {
    const { view } = await this.effective(input.namespaceId);
    const cls = view.resolvedView.classes.find((c) => c.key === input.subjectClassKey);
    if (cls === undefined) {
      return fail("unknown_class", "subject_class");
    }
    const property = cls.properties.find(
      (candidate) => candidate.key === input.predicate || candidate.name === input.predicate,
    );
    if (property === undefined) {
      return fail("unknown_property", "predicate");
    }
    if (property.type !== input.value.type) {
      return fail("type_mismatch", "value");
    }
    return OK;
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
