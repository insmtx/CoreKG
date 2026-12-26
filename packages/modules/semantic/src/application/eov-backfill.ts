import type { Id } from "@corekg/shared";
import type { GraphTransactions } from "./graph-ports.js";

export interface BackfillResult {
  bound: number;
  failed: Array<{ graphId: Id; message: string }>;
}

const PAGE_SIZE = 100;

/**
 * Binds legacy graphs that predate EOV binding (`ontology_binding_id IS NULL`)
 * through the real EOV writer: one transaction per graph producing the initial
 * EOV + binding event + outbox event together. Runs at module init before
 * listen. The graph row lock plus a recheck under the lock make concurrent
 * startups safe; a graph whose family chain cannot resolve fails alone and is
 * retried on the next startup — nothing is deleted or half-bound.
 */
export class EovBackfillService {
  constructor(private readonly transactions: GraphTransactions) {}

  async backfillUnbound(): Promise<BackfillResult> {
    let bound = 0;
    const failed: Array<{ graphId: Id; message: string }> = [];
    let afterId: Id = 0;
    for (;;) {
      // Page outside the write transactions so one failing graph cannot roll
      // back the cursor; ascending ids make the pass single-shot.
      const ids = await this.transactions.run(({ binding }) =>
        binding.listUnboundGraphIds(afterId, PAGE_SIZE),
      );
      if (ids.length === 0) break;
      for (const graphId of ids) {
        afterId = graphId;
        try {
          const created = await this.transactions.run(async ({ binding }) => {
            await binding.lockGraph(graphId);
            // Recheck under the lock: a concurrent startup may have bound it.
            if ((await binding.currentBinding(graphId)) !== undefined) return false;
            const graph = await binding.loadGraph(graphId);
            if (graph === undefined) return false;
            await binding.rebind(graph, "initial", null);
            return true;
          });
          if (created) bound += 1;
        } catch (error) {
          failed.push({
            graphId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    return { bound, failed };
  }
}
