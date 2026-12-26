import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { CandidateExplanation } from "../domain/resolution-match.js";
import type { OntologyResolverPort } from "./ontology-resolver.js";
import type { ResolutionMatcher, ResolutionMatchDataPort } from "./resolution-matcher.js";
import type { ResolutionTransactions } from "./resolution-ports.js";

/** Structural graph lookup; satisfied by `createGraphDirectory`. */
export interface ResolutionGraphLookup {
  findById(id: Id): Promise<{ id: Id; orgId: Id; namespaceId: Id } | undefined>;
  findByNamespace(orgId: Id, namespaceId: Id): Promise<{ id: Id; orgId: Id; namespaceId: Id } | undefined>;
}

/** `entityId: 0` means the whole namespace. */
export interface ResolutionEnqueuer {
  submit(input: { orgId: Id; namespaceId: Id; graphId: Id; entityId: Id }): Promise<{ created: boolean }>;
}

export interface ResolutionGenerateResult {
  created: number;
  updated: number;
  skipped: number;
  queued: boolean;
}

export interface ResolutionGenerationDeps {
  transactions: ResolutionTransactions;
  matcher: ResolutionMatcher;
  graphs: ResolutionGraphLookup;
  data: ResolutionMatchDataPort;
  /** Resolves the EOV once per run instead of once per pair. */
  ontology?: OntologyResolverPort;
  enqueuer?: ResolutionEnqueuer;
}

/**
 * Candidate generation orchestration (design §6.2): blocking pairs feed the
 * cascade matcher, results upsert as `proposed` candidates. Layers 1-3 run
 * inline; layers 4-6 run in the `graph.resolve` job. Nothing here merges.
 */
export class ResolutionGenerationService {
  constructor(private readonly deps: ResolutionGenerationDeps) {}

  /** Manual regeneration for a namespace; queues the async stage when possible. */
  async generate(input: { orgId: Id; namespaceId: Id; force?: boolean }): Promise<ResolutionGenerateResult> {
    const graph = await this.deps.graphs.findByNamespace(input.orgId, input.namespaceId);
    if (graph === undefined) return { created: 0, updated: 0, skipped: 0, queued: false };
    const counts = await this.runPairs(graph, undefined, input.force ?? false, "sync");
    const queued = await this.enqueue(graph, 0);
    return { ...counts, queued };
  }

  async entityChanged(input: { orgId: Id; namespaceId: Id; entityId: Id }): Promise<void> {
    const graph = await this.deps.graphs.findByNamespace(input.orgId, input.namespaceId);
    if (graph === undefined) return;
    await this.runPairs(graph, input.entityId, false, "sync");
    await this.enqueue(graph, input.entityId);
  }

  async relationChanged(input: { orgId: Id; namespaceId: Id; relationId: Id }): Promise<void> {
    const endpoints = await this.deps.data.relationEndpoints(input);
    if (endpoints === undefined) return;
    await this.entityChanged({ ...input, entityId: endpoints.subjectId });
    if (endpoints.objectId !== endpoints.subjectId) {
      await this.entityChanged({ ...input, entityId: endpoints.objectId });
    }
  }

  /** Worker entry: internal ids from the job payload, ownership rechecked fail-closed. */
  async runAsync(input: { orgId: Id; namespaceId: Id; graphId: Id; entityId: Id }): Promise<void> {
    const graph = await this.deps.graphs.findById(input.graphId);
    if (
      graph === undefined ||
      graph.orgId !== input.orgId ||
      graph.namespaceId !== input.namespaceId
    ) {
      throw new AppError("not_found", 404, "graph not found");
    }
    await this.runPairs(graph, input.entityId === 0 ? undefined : input.entityId, false, "async");
  }

  private async enqueue(
    graph: { id: Id; orgId: Id; namespaceId: Id },
    entityId: Id,
  ): Promise<boolean> {
    if (this.deps.enqueuer === undefined) return false;
    const result = await this.deps.enqueuer.submit({
      orgId: graph.orgId,
      namespaceId: graph.namespaceId,
      graphId: graph.id,
      entityId,
    });
    return result.created;
  }

  private async runPairs(
    graph: { id: Id; orgId: Id; namespaceId: Id },
    entityId: Id | undefined,
    force: boolean,
    stage: "sync" | "async",
  ): Promise<{ created: number; updated: number; skipped: number }> {
    // Reads and matching (incl. LLM HTTP) run outside the exclusive lock; only
    // the upsert phase is serialized per namespace. Concurrent compute is safe:
    // upserts are idempotent under the higher-score/lower-layer rule, and the
    // repo rechecks liveness before writing.
    const ontology =
      this.deps.ontology === undefined ? undefined : await this.deps.ontology.resolveEffective(graph.id);
    const pairs = await this.deps.transactions.run(({ resolutions }) =>
      resolutions.listBlockingPairs(graph.orgId, graph.namespaceId, entityId),
    );
    const matched: Array<{ entityA: Id; entityB: Id; explanation: CandidateExplanation }> = [];
    let skipped = 0;
    for (const pair of pairs) {
      const explanation = await this.deps.matcher.match({
        orgId: graph.orgId,
        namespaceId: graph.namespaceId,
        graphId: graph.id,
        entityAId: pair.entityA,
        entityBId: pair.entityB,
        stage,
        ...(ontology === undefined ? {} : { ontology }),
      });
      if (explanation === undefined) {
        skipped += 1;
        continue;
      }
      matched.push({ ...pair, explanation });
    }
    return this.deps.transactions.runExclusive(graph.namespaceId, async ({ resolutions }) => {
      const counts = { created: 0, updated: 0, skipped };
      for (const { entityA, entityB, explanation } of matched) {
        const outcome = await resolutions.upsertCandidate({
          orgId: graph.orgId,
          namespaceId: graph.namespaceId,
          entityA,
          entityB,
          explanation,
          force,
        });
        counts[outcome] += 1;
      }
      return counts;
    });
  }
}
