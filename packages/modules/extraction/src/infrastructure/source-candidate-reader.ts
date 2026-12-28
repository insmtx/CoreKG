import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { CandidateTarget, SourceCandidateView } from "../domain/extraction.js";
import { PostgresExtractionRepository } from "./postgres-extraction.repository.js";

/**
 * Reverse publication mapping reader for semantic's SourceCandidateReader
 * port (structural match; semantic never imports extraction internals).
 */
export function createSourceCandidateReader(db: Db): {
  listSourceCandidates(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: CandidateTarget;
    targetPublicId: string;
  }): Promise<SourceCandidateView[]>;
} {
  const repository = new PostgresExtractionRepository(db);
  return {
    listSourceCandidates: (input) => repository.listSourceCandidates(input),
  };
}
