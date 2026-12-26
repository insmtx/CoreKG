import type { Id } from "@corekg/shared";
import type { FactValue } from "../domain/fact.js";
import { isEmptyValue, matchesPropertyType } from "../domain/ontology-resolution.js";
import type { ResolvedClass } from "../domain/ontology-resolution.js";
import type { OntologyResolverPort } from "./ontology-resolver.js";
import type {
  OntologyPort,
  OntologyPropertyRecord,
  OntologyRepository,
  OntologySummary,
  ValidationError,
  ValidationResult,
} from "./ports.js";

/**
 * Validates proposed knowledge against the ontologies visible to one org.
 * Customer classes shadow industry and platform classes with the same name.
 *
 * Graph-scoped reads resolve by logical key through the EOV resolver
 * (`resolveClassByKey` / `validateClassValue`); the org-scoped name lookups
 * below are the legacy path kept for callers that predate EOV binding.
 */
export class OntologyService implements OntologyPort {
  constructor(
    private readonly repo: OntologyRepository,
    private readonly resolver?: OntologyResolverPort,
  ) {}

  /** Effective class by logical key from the graph's bound (or given) EOV. */
  resolveClassByKey(graphId: Id, classKey: string, eovId?: Id): Promise<ResolvedClass | undefined> {
    return this.requireResolver().resolveClass(
      eovId === undefined ? { graphId, classKey } : { graphId, classKey, eovId },
    );
  }

  /** Validate entity properties against the graph's effective class by key. */
  validateClassValue(
    graphId: Id,
    classKey: string,
    properties: Record<string, unknown>,
  ): Promise<ValidationResult> {
    return this.requireResolver().validateClassValue({ graphId, classKey, properties });
  }

  private requireResolver(): OntologyResolverPort {
    if (this.resolver === undefined) {
      throw new Error("OntologyService has no ontology resolver configured");
    }
    return this.resolver;
  }

  async resolveClass(orgId: Id, name: string): Promise<Id | undefined> {
    return (await this.repo.findClass(orgId, name))?.id;
  }

  async resolveRelationType(orgId: Id, name: string): Promise<Id | undefined> {
    return (await this.repo.findRelationType(orgId, name))?.id;
  }

  async validateEntity(input: {
    orgId: Id;
    classId: Id;
    properties: Record<string, unknown>;
  }): Promise<ValidationResult> {
    const ontologyClass = await this.repo.findClassById(input.orgId, input.classId);
    if (ontologyClass === undefined) {
      return fail("unknown_class", "class");
    }

    const properties = await this.propertiesOf(input.classId);
    const errors: ValidationError[] = [];
    for (const property of properties.values()) {
      const value = input.properties[property.name];
      if (property.required && isEmptyValue(value)) {
        errors.push({ code: "missing_required", field: property.name });
      }
    }
    for (const [name, value] of Object.entries(input.properties)) {
      const property = properties.get(name);
      if (property === undefined) {
        errors.push({ code: "unknown_property", field: name });
      } else if (!isEmptyValue(value) && !matchesPropertyType(property.type, value)) {
        errors.push({ code: "type_mismatch", field: name });
      }
    }
    return errors.length === 0 ? OK : { ok: false, errors };
  }

  async validateRelation(input: {
    orgId: Id;
    relationTypeId: Id;
    subjectClassId: Id;
    objectClassId: Id;
  }): Promise<ValidationResult> {
    const relation = await this.repo.findRelationTypeById(input.orgId, input.relationTypeId);
    if (relation === undefined) {
      return fail("unknown_class", "relation_type");
    }

    const errors: ValidationError[] = [];
    if (relation.subjectClassId !== null) {
      const ancestry = await this.repo.classAncestry(input.subjectClassId);
      if (!ancestry.includes(relation.subjectClassId)) {
        errors.push({ code: "class_mismatch", field: "subject" });
      }
    }
    if (relation.objectClassId !== null) {
      const ancestry = await this.repo.classAncestry(input.objectClassId);
      if (!ancestry.includes(relation.objectClassId)) {
        errors.push({ code: "class_mismatch", field: "object" });
      }
    }
    return errors.length === 0 ? OK : { ok: false, errors };
  }

  async validateFact(input: {
    orgId: Id;
    subjectClassId: Id;
    predicate: string;
    value: FactValue;
  }): Promise<ValidationResult> {
    const ontologyClass = await this.repo.findClassById(input.orgId, input.subjectClassId);
    if (ontologyClass === undefined) {
      return fail("unknown_class", "subject_class");
    }

    const property = (await this.propertiesOf(input.subjectClassId)).get(input.predicate);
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

  /** Nearest class wins; dedup by logical key (name fallback for legacy rows). */
  private async propertiesOf(classId: Id): Promise<Map<string, OntologyPropertyRecord>> {
    const ancestry = await this.repo.classAncestry(classId);
    const order = new Map(ancestry.map((id, index) => [id, index]));
    const records = await this.repo.propertiesForClasses(ancestry);
    records.sort((a, b) => (order.get(a.classId) ?? 0) - (order.get(b.classId) ?? 0));
    const byName = new Map<string, OntologyPropertyRecord>();
    const seenKeys = new Set<string>();
    for (const record of records) {
      const logicalKey = record.propertyKey ?? record.name;
      if (seenKeys.has(logicalKey)) continue;
      seenKeys.add(logicalKey);
      if (!byName.has(record.name)) {
        byName.set(record.name, record);
      }
    }
    return byName;
  }
}

const OK: ValidationResult = { ok: true, errors: [] };

function fail(code: ValidationError["code"], field: string): ValidationResult {
  return { ok: false, errors: [{ code, field }] };
}
