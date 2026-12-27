import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import {
  validateCandidateAgainstEov,
  type CandidatePayloadShape,
  type CandidateValidationError,
  type CandidateValidationInput,
} from "../application/candidate-validation.js";
import { OntologyService } from "../application/ontology-service.js";
import { OntologyResolver } from "../application/ontology-resolver.js";
import { PostgresGraphRepository } from "./postgres-graph.repository.js";
import { PostgresOntologyRepository } from "./postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "./postgres-ontology-resolver.js";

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
      const result = await validateCandidateAgainstEov(ontology, input);
      return {
        payload: result.payload,
        errors: result.validationErrors,
        effectiveOntologyVersionId: result.effectiveOntologyVersionId,
      };
    },
  };
}
