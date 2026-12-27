import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  BindingChangeResult,
  BindingGraphContext,
  EffectiveOntologyBindingPort,
  EovBindingRepository,
  EovGraphView,
  StoredEov,
  UpgradeImpact,
} from "./graph-binding-ports.js";
import type { GraphTransactions } from "./graph-ports.js";

/**
 * Upgrade preview/accept/rollback over the graph's EOV binding (§6.1). Every
 * use case runs in one transaction; a blocked upgrade changes nothing and
 * surfaces the impact report. Rollback only re-points at an EOV this graph has
 * bound before — history is append-only and never rewritten.
 */
export class EovBindingService implements EffectiveOntologyBindingPort {
  constructor(private readonly transactions: GraphTransactions) {}

  async current(graphId: Id): Promise<Id> {
    return this.transactions.run(async ({ binding }) => {
      await this.loadGraph(binding, graphId);
      return this.requireBinding(binding, graphId);
    });
  }

  async view(graphId: Id): Promise<EovGraphView> {
    return this.transactions.run(async ({ binding }) => {
      const graph = await this.loadGraph(binding, graphId);
      await this.requireBinding(binding, graphId);
      const view = await binding.graphView(graph);
      if (view === undefined) {
        throw new AppError("not_found", 404, "graph has no ontology binding");
      }
      return view;
    });
  }

  async previewUpgrade(graphId: Id): Promise<UpgradeImpact> {
    return this.transactions.run(async ({ binding }) => {
      const graph = await this.loadGraph(binding, graphId);
      const current = await this.currentEov(binding, graph);
      const candidate = await binding.prepareCandidate(graph);
      const { affected, blockers } = await binding.impact(
        graph,
        current.resolvedView,
        candidate.resolvedView,
      );
      return {
        upgradeAvailable: candidate.contentHash !== current.contentHash,
        currentHash: current.contentHash,
        candidateHash: candidate.contentHash,
        members: candidate.members,
        affected,
        blockers,
        blocked: blockers.length > 0,
      };
    });
  }

  async acceptUpgrade(input: {
    graphId: Id;
    actorId: Id;
    candidateHash?: string;
    reason?: string;
  }): Promise<BindingChangeResult> {
    return this.transactions.run(async ({ binding }) => {
      const graph = await this.loadGraph(binding, input.graphId);
      await binding.lockGraph(graph.id);
      const current = await this.currentEov(binding, graph);
      const candidate = await binding.prepareCandidate(graph);
      if (input.candidateHash !== undefined && input.candidateHash !== candidate.contentHash) {
        throw new AppError("conflict", 409, "ontology candidate changed since preview");
      }
      if (candidate.contentHash === current.contentHash) {
        throw new AppError("conflict", 409, "no ontology upgrade available");
      }
      const { affected, blockers } = await binding.impact(
        graph,
        current.resolvedView,
        candidate.resolvedView,
      );
      if (blockers.length > 0) {
        throw new AppError("ontology_upgrade_blocked", 409, "ontology upgrade blocked", {
          impact: { affected, blockers },
        });
      }
      return binding.commitRebind(graph, candidate, "upgrade", input.actorId, {
        affected,
        blockers,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      });
    });
  }

  async rollback(input: {
    graphId: Id;
    targetEovPublicId: string;
    actorId: Id;
    reason?: string;
  }): Promise<BindingChangeResult> {
    return this.transactions.run(async ({ binding }) => {
      const graph = await this.loadGraph(binding, input.graphId);
      await binding.lockGraph(graph.id);
      await this.requireBinding(binding, input.graphId);
      // Scoped lookup: another graph's EOV is indistinguishable from a missing one.
      const target = await binding.findEovByPublicId(input.graphId, input.targetEovPublicId);
      if (target === undefined) {
        throw new AppError("not_found", 404, "effective ontology version not found");
      }
      if (!(await binding.everBound(input.graphId, target.id))) {
        throw new AppError("conflict", 409, "effective ontology version was never bound");
      }
      const current = await this.currentEov(binding, graph);
      const { affected, blockers } = await binding.impact(
        graph,
        current.resolvedView,
        target.resolvedView,
      );
      return binding.commitRollback(graph, target, input.actorId, {
        affected,
        blockers,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      });
    });
  }

  private async loadGraph(
    binding: EovBindingRepository,
    graphId: Id,
  ): Promise<BindingGraphContext> {
    const graph = await binding.loadGraph(graphId);
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    return graph;
  }

  private async requireBinding(binding: EovBindingRepository, graphId: Id): Promise<Id> {
    const eovId = await binding.currentBinding(graphId);
    if (eovId === undefined) {
      throw new AppError("not_found", 404, "graph has no ontology binding");
    }
    return eovId;
  }

  private async currentEov(
    binding: EovBindingRepository,
    graph: BindingGraphContext,
  ): Promise<StoredEov> {
    await this.requireBinding(binding, graph.id);
    const view = await binding.currentView(graph);
    if (view === undefined) {
      throw new AppError("not_found", 404, "graph has no ontology binding");
    }
    return view;
  }
}
