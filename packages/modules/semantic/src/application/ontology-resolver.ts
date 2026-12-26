import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { EffectiveOntologyVersion } from "../domain/effective-ontology.js";
import {
  effectiveProperties,
  isEmptyValue,
  isResolvedOntologyView,
  matchesEnum,
  matchesPropertyType,
  type ResolvedClass,
  type ResolvedOntologyView,
  type ResolvedProperty,
  type ResolvedRelation,
} from "../domain/ontology-resolution.js";
import type { ValidationError, ValidationResult } from "./ports.js";

/** The effective ontology bound to a graph, identified by its immutable EOV. */
export interface EffectiveOntologyView {
  eovId: Id;
  contentHash: string;
  resolvedView: ResolvedOntologyView;
}

/**
 * Resolves effective ontology definitions by logical key. The current binding
 * comes from `knowledge_graphs.ontology_binding_id`; an explicit `eovId`
 * resolves a historical EOV of the same graph. Resolution reads only the
 * EOV's own immutable snapshot (members included), never the families' latest
 * published versions, so a parent publishing a new version cannot change an
 * already-bound graph's semantics.
 */
export interface OntologyResolverPort {
  resolveEffective(graphId: Id): Promise<EffectiveOntologyView>;
  resolveClass(input: { graphId: Id; eovId?: Id; classKey: string }): Promise<ResolvedClass | undefined>;
  resolveProperty(input: {
    graphId: Id;
    classKey: string;
    propertyKey: string;
  }): Promise<ResolvedProperty | undefined>;
  resolveRelation(input: { graphId: Id; relationKey: string }): Promise<ResolvedRelation | undefined>;
  validateClassValue(input: {
    graphId: Id;
    classKey: string;
    properties: Record<string, unknown>;
  }): Promise<ValidationResult>;
}

/** Read side of EOV resolution, implemented by the Postgres store. */
export interface OntologyResolutionStore {
  /** Current binding of a graph; undefined when the graph has no EOV yet. */
  bindingEovId(graphId: Id): Promise<Id | undefined>;
  findEov(eovId: Id): Promise<EffectiveOntologyVersion | undefined>;
}

export class OntologyResolver implements OntologyResolverPort {
  constructor(private readonly store: OntologyResolutionStore) {}

  async resolveEffective(graphId: Id): Promise<EffectiveOntologyView> {
    const eovId = await this.store.bindingEovId(graphId);
    if (eovId === undefined) {
      throw new AppError("not_found", 404, "graph has no ontology binding");
    }
    return this.readEov(graphId, eovId);
  }

  async resolveClass(input: {
    graphId: Id;
    eovId?: Id;
    classKey: string;
  }): Promise<ResolvedClass | undefined> {
    const view = await this.viewFor(input.graphId, input.eovId);
    return view.classes.find((cls) => cls.key === input.classKey);
  }

  async resolveProperty(input: {
    graphId: Id;
    classKey: string;
    propertyKey: string;
  }): Promise<ResolvedProperty | undefined> {
    const view = await this.viewFor(input.graphId);
    // Inherited properties resolve too; nearest declaration wins.
    return effectiveProperties(view, input.classKey).find(
      (property) => property.key === input.propertyKey,
    );
  }

  async resolveRelation(input: {
    graphId: Id;
    relationKey: string;
  }): Promise<ResolvedRelation | undefined> {
    const view = await this.viewFor(input.graphId);
    return view.relations.find((relation) => relation.key === input.relationKey);
  }

  async validateClassValue(input: {
    graphId: Id;
    classKey: string;
    properties: Record<string, unknown>;
  }): Promise<ValidationResult> {
    const view = await this.viewFor(input.graphId);
    const cls = view.classes.find((candidate) => candidate.key === input.classKey);
    if (cls === undefined) {
      return { ok: false, errors: [{ code: "unknown_class", field: "class" }] };
    }
    const errors: ValidationError[] = [];
    // Subclasses inherit their ancestors' properties, nearest declaration wins.
    const properties = effectiveProperties(view, input.classKey);
    const byKey = new Map(properties.map((property) => [property.key, property]));
    for (const property of properties) {
      if (property.required && isEmptyValue(input.properties[property.key])) {
        errors.push({ code: "missing_required", field: property.key });
      }
    }
    for (const [key, value] of Object.entries(input.properties)) {
      const property = byKey.get(key);
      if (property === undefined) {
        errors.push({ code: "unknown_property", field: key });
        continue;
      }
      if (isEmptyValue(value)) continue;
      if (!matchesPropertyType(property.type, value)) {
        errors.push({ code: "type_mismatch", field: key });
        continue;
      }
      if (property.enumValues !== null && !matchesEnum(property.enumValues, value)) {
        errors.push({ code: "type_mismatch", field: key });
      }
    }
    return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors };
  }

  private async viewFor(graphId: Id, eovId?: Id): Promise<ResolvedOntologyView> {
    const id = eovId ?? (await this.store.bindingEovId(graphId));
    if (id === undefined) {
      throw new AppError("not_found", 404, "graph has no ontology binding");
    }
    return (await this.readEov(graphId, id)).resolvedView;
  }

  private async readEov(graphId: Id, eovId: Id): Promise<EffectiveOntologyView> {
    const eov = await this.store.findEov(eovId);
    // Ownership fails closed: another graph's EOV is indistinguishable from a
    // missing one, so EOV existence never leaks across graphs.
    if (eov === undefined || eov.graphId !== graphId) {
      throw new AppError("not_found", 404, "effective ontology version not found");
    }
    if (!isResolvedOntologyView(eov.resolvedView)) {
      throw new AppError("internal_error", 500, "unsupported resolved ontology view");
    }
    // The snapshot is authoritative, members included: it is immutable and
    // archive-proof, and its ordering is what the content hash covers.
    return { eovId, contentHash: eov.contentHash, resolvedView: eov.resolvedView };
  }
}
