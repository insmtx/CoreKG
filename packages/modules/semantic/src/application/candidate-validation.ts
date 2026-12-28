import type { CandidateValidationError, EvidenceSpan } from "@corekg/contracts";
import type { Id } from "@corekg/shared";
import type { FactValue } from "../domain/fact.js";
import type { OntologyPort, ValidationError } from "./ports.js";

// Infrastructure adapters may not import contracts; they take the wire types
// through this application module.
export type { CandidateValidationError, EvidenceSpan };

/**
 * Candidate validation against the graph's current bound EOV (Task 2.4
 * ruling 4). Pure with respect to the injected ontology port: resolves
 * logical keys/ids, normalizes the stored payload and collects wire-safe
 * errors. Unbound graphs are tolerated (no EOV checks, null stamp), mirroring
 * the legacy publication writer.
 */
/**
 * Stored candidate payload shapes, structurally identical to extraction's
 * domain payloads (extraction owns the authoritative definition; semantic
 * never imports it, so the shapes are mirrored as type aliases).
 */
export type CandidatePayloadShape =
  | {
      class: string;
      class_id: Id | null;
      name: string;
      properties: Record<string, unknown>;
      evidence_spans?: EvidenceSpan[];
    }
  | {
      type: string;
      type_id: Id | null;
      subject_name: string;
      object_name: string;
      subject_tag_id: Id | null;
      object_tag_id: Id | null;
      properties: Record<string, unknown>;
      evidence_spans?: EvidenceSpan[];
    }
  | {
      subject_name: string;
      subject_tag_id: Id | null;
      predicate: string;
      value:
        | { type: "string"; value: string }
        | { type: "number"; value: number }
        | { type: "time"; value: string }
        | { type: "bool"; value: boolean };
      valid_from?: string;
      valid_to?: string | null;
      evidence_spans?: EvidenceSpan[];
    }
  | {
      subject_name: string;
      subject_tag_id: Id | null;
      event_type: string;
      occurred_at: string;
      properties: Record<string, unknown>;
      evidence_spans?: EvidenceSpan[];
    };

export interface CandidateValidationInput {
  orgId: Id;
  namespaceId: Id;
  graphId: Id;
  targetType: "entity" | "relation" | "fact" | "event";
  payload: CandidatePayloadShape;
}

export interface CandidateValidationOutput {
  payload: CandidatePayloadShape;
  validationErrors: CandidateValidationError[];
  effectiveOntologyVersionId: Id | null;
}

export async function validateCandidateAgainstEov(
  ontology: OntologyPort,
  input: CandidateValidationInput,
): Promise<CandidateValidationOutput> {
  const view = await ontology.effectiveView(input.namespaceId);
  if (view === undefined) {
    return { payload: input.payload, validationErrors: [], effectiveOntologyVersionId: null };
  }
  const eovId = await ontology.boundEovId(input.namespaceId);
  const errors: CandidateValidationError[] = [];
  const payload: Record<string, unknown> = { ...input.payload };

  if (input.targetType === "entity") {
    const name = str(payload.name).trim();
    if (name === "") errors.push(wire({ code: "missing_required", field: "name" }, "entity"));
    const classId = toIdOrNull(payload.class_id);
    const rawClass = str(payload.class);
    let ref = classId === null ? undefined : await ontology.resolveClass(input.namespaceId, { classId });
    if (ref === undefined && rawClass !== "") {
      const cls = view.classes.find((c) => c.key === rawClass || c.name === rawClass);
      if (cls !== undefined) {
        ref = await ontology.resolveClass(input.namespaceId, { name: cls.name });
      }
    }
    if (ref === undefined) {
      errors.push(wire({ code: "unknown_class", field: "class" }, "entity"));
      payload.class = rawClass;
      payload.class_id = null;
    } else {
      payload.class = ref.classKey;
      payload.class_id = ref.classId;
      const properties = record(payload.properties);
      const validation = await ontology.validateEntity({
        namespaceId: input.namespaceId,
        classKey: ref.classKey,
        properties,
      });
      if (!validation.ok) errors.push(...validation.errors.map((e) => wire(e, "entity")));
    }
  } else if (input.targetType === "relation") {
    if (str(payload.subject_name).trim() === "") {
      errors.push(wire({ code: "missing_required", field: "subject_name" }, "relation"));
    }
    if (str(payload.object_name).trim() === "") {
      errors.push(wire({ code: "missing_required", field: "object_name" }, "relation"));
    }
    const typeId = toIdOrNull(payload.type_id);
    const rawType = str(payload.type);
    let ref =
      typeId === null ? undefined : await ontology.resolveRelationType(input.namespaceId, { relationTypeId: typeId });
    if (ref === undefined && rawType !== "") {
      const relation = view.relations.find((r) => r.key === rawType || r.name === rawType);
      if (relation !== undefined) {
        ref = await ontology.resolveRelationType(input.namespaceId, { name: relation.name });
      }
    }
    if (ref === undefined) {
      errors.push(wire({ code: "unknown_relation_type", field: "type" }, "relation"));
      payload.type = rawType;
      payload.type_id = null;
    } else {
      payload.type = ref.relationKey;
      payload.type_id = ref.relationTypeId;
      const subject = await endpointClass(ontology, input.namespaceId, payload.subject_tag_id);
      const object = await endpointClass(ontology, input.namespaceId, payload.object_tag_id);
      if (subject.classId !== null) payload.subject_tag_id = subject.classId;
      if (object.classId !== null) payload.object_tag_id = object.classId;
      const validation = await ontology.validateRelation({
        namespaceId: input.namespaceId,
        relationKey: ref.relationKey,
        subjectClassKey: subject.classKey,
        objectClassKey: object.classKey,
      });
      if (!validation.ok) errors.push(...validation.errors.map((e) => wire(e, "relation")));
    }
  } else if (input.targetType === "fact") {
    const predicate = str(payload.predicate).trim();
    if (predicate === "") {
      errors.push(wire({ code: "invalid_predicate", field: "predicate" }, "fact"));
    }
    const subject = await endpointClass(ontology, input.namespaceId, payload.subject_tag_id);
    if (subject.classId !== null) payload.subject_tag_id = subject.classId;
    if (subject.classKey === null) {
      // Without a subject class the predicate cannot resolve (§6.3).
      if (predicate !== "") {
        errors.push(wire({ code: "class_mismatch", field: "subject" }, "fact"));
      }
    } else if (predicate !== "") {
      const property = await ontology.resolveFactProperty(input.namespaceId, subject.classKey, predicate);
      if (property === undefined) {
        errors.push(wire({ code: "unknown_property", field: "predicate" }, "fact"));
      } else {
        payload.predicate = property.propertyKey;
        const value = factValue(payload.value);
        if (value === undefined) {
          errors.push(wire({ code: "type_mismatch", field: "value" }, "fact"));
        } else {
          const validation = await ontology.validateFact({
            namespaceId: input.namespaceId,
            subjectClassKey: subject.classKey,
            predicate: property.propertyKey,
            value,
          });
          if (!validation.ok) errors.push(...validation.errors.map((e) => wire(e, "fact")));
        }
      }
    }
  } else {
    if (str(payload.subject_name).trim() === "") {
      errors.push(wire({ code: "missing_required", field: "subject_name" }, "event"));
    }
    if (str(payload.event_type).trim() === "") {
      errors.push(wire({ code: "missing_required", field: "event_type" }, "event"));
    }
    const occurredAt = payload.occurred_at;
    if (typeof occurredAt !== "string" || Number.isNaN(Date.parse(occurredAt))) {
      errors.push(wire({ code: "type_mismatch", field: "occurred_at" }, "event"));
    }
  }

  return {
    payload: payload as CandidatePayloadShape,
    validationErrors: errors,
    effectiveOntologyVersionId: eovId,
  };
}

async function endpointClass(
  ontology: OntologyPort,
  namespaceId: Id,
  tagId: unknown,
): Promise<{ classId: Id | null; classKey: string | null }> {
  const id = toIdOrNull(tagId);
  if (id === null) return { classId: null, classKey: null };
  const ref = await ontology.resolveClass(namespaceId, { classId: id });
  return ref === undefined
    ? { classId: null, classKey: null }
    : { classId: ref.classId, classKey: ref.classKey };
}

/**
 * Internal ValidationError -> contracts snake_case wire shape (Task 2.6).
 * Undefined optionals are omitted so the result parses against
 * candidateValidationErrorSchema; shared by the publication writer and the
 * publish-record restorer so persisted/422 errors never leak camelCase keys.
 */
export function validationErrorToWire(error: ValidationError): CandidateValidationError {
  return {
    code: error.code,
    field: error.field,
    ...(error.message === undefined ? {} : { message: error.message }),
    ...(error.ruleId === undefined ? {} : { rule_id: error.ruleId }),
    ...(error.ruleKind === undefined ? {} : { rule_kind: error.ruleKind }),
    ...(error.objectType === undefined ? {} : { object_type: error.objectType }),
  };
}

function wire(error: ValidationError, objectType: "entity" | "relation" | "fact" | "event"): CandidateValidationError {
  return { ...validationErrorToWire(error), object_type: objectType };
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toIdOrNull(value: unknown): Id | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function factValue(raw: unknown): FactValue | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (value.type === "string" && typeof value.value === "string") {
    return { type: "string", value: value.value };
  }
  if (value.type === "number" && typeof value.value === "number" && Number.isFinite(value.value)) {
    return { type: "number", value: value.value };
  }
  if (value.type === "bool" && typeof value.value === "boolean") {
    return { type: "bool", value: value.value };
  }
  if (value.type === "time" && typeof value.value === "string") {
    const parsed = new Date(value.value);
    if (!Number.isNaN(parsed.getTime())) return { type: "time", value: parsed };
  }
  return undefined;
}
