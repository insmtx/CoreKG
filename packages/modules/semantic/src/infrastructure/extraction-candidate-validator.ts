import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import {
  validateCandidateAgainstEov,
  type CandidatePayloadShape,
  type CandidateValidationError,
  type CandidateValidationInput,
} from "../application/candidate-validation.js";
import { normalizeEntityName } from "../domain/entity.js";
import { OntologyService } from "../application/ontology-service.js";
import { OntologyResolver } from "../application/ontology-resolver.js";
import { PostgresGraphRepository } from "./postgres-graph.repository.js";
import { PostgresOntologyRepository } from "./postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "./postgres-ontology-resolver.js";

function toIdOrNull(value: unknown): Id | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Resolve an endpoint's class id from its entity name. When a candidate edit
 * changes subject/object text it clears the stale tag id (frontend I1); without
 * a class the EOV check would flag a spurious class_mismatch, so re-resolve the
 * class from the (edited) name the same way publication resolves endpoints.
 */
async function endpointClassIdByName(db: Db, namespaceId: Id, name: string): Promise<Id | null> {
  const normalized = normalizeEntityName(name);
  if (normalized === "") return null;
  const result = await sql<{ class_id: string | null }>`
    select class_id from entities
    where namespace_id = ${namespaceId} and normalized_name = ${normalized} and merged_into is null
    order by (status in ('active', 'published')) desc, id
    limit 1
  `.execute(db);
  const row = result.rows[0];
  if (row === undefined || row.class_id === null) return null;
  return Number(row.class_id);
}

/**
 * Semantic adapter for extraction's CandidateValidator port (ruling 4).
 * Validation only spreads/normalizes the stored payload, so the shape is
 * preserved across the boundary.
 */
export function createExtractionCandidateValidator(db: Db): {
  validate(input: CandidateValidationInput): Promise<{
    payload: CandidatePayloadShape;
    errors: CandidateValidationError[];
    effectiveOntologyVersionId: Id | null;
  }>;
} {
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  return {
    async validate(input) {
      const payload: Record<string, unknown> = { ...(input.payload as Record<string, unknown>) };
      if (input.targetType === "relation" || input.targetType === "fact") {
        if (toIdOrNull(payload.subject_tag_id) === null && typeof payload.subject_name === "string") {
          const classId = await endpointClassIdByName(db, input.namespaceId, payload.subject_name);
          if (classId !== null) payload.subject_tag_id = classId;
        }
        if (
          input.targetType === "relation" &&
          toIdOrNull(payload.object_tag_id) === null &&
          typeof payload.object_name === "string"
        ) {
          const classId = await endpointClassIdByName(db, input.namespaceId, payload.object_name);
          if (classId !== null) payload.object_tag_id = classId;
        }
      }
      const result = await validateCandidateAgainstEov(ontology, {
        ...input,
        payload: payload as CandidatePayloadShape,
      });
      return {
        payload: result.payload,
        errors: result.validationErrors,
        effectiveOntologyVersionId: result.effectiveOntologyVersionId,
      };
    },
  };
}
