import type { Db } from "@corekg/framework";
import { OntologyResolver } from "../application/ontology-resolver.js";
import { ResolutionGenerationService } from "../application/resolution-generation.js";
import type { ResolutionEnqueuer } from "../application/resolution-generation.js";
import {
  ResolutionMatcher,
  type ResolutionEmbeddingLookup,
  type ResolutionLlmDeps,
} from "../application/resolution-matcher.js";
import { createGraphDirectory } from "./graph-directory.js";
import { PostgresOntologyResolutionStore } from "./postgres-ontology-resolver.js";
import { PostgresResolutionMatchData } from "./postgres-resolution-match.repository.js";
import { PostgresResolutionTransactions } from "./postgres-resolution.repository.js";

/**
 * Assembly helper shared by the graph API (sync layers + enqueue) and the
 * worker (async layers with the model gateway). Optional ports degrade with
 * recorded reasons instead of failing generation.
 */
export function createResolutionGeneration(
  db: Db,
  options: {
    llm?: ResolutionLlmDeps;
    embeddings?: ResolutionEmbeddingLookup;
    enqueuer?: ResolutionEnqueuer;
  } = {},
): ResolutionGenerationService {
  const data = new PostgresResolutionMatchData(db);
  const ontology = new OntologyResolver(new PostgresOntologyResolutionStore(db));
  return new ResolutionGenerationService({
    transactions: new PostgresResolutionTransactions(db),
    matcher: new ResolutionMatcher({
      data,
      ontology,
      ...(options.embeddings === undefined ? {} : { embeddings: options.embeddings }),
      ...(options.llm === undefined ? {} : { llm: options.llm }),
    }),
    graphs: createGraphDirectory(db),
    data,
    ontology,
    ...(options.enqueuer === undefined ? {} : { enqueuer: options.enqueuer }),
  });
}
