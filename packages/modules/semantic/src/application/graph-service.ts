import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { GraphReviewerRole, KnowledgeGraph } from "../domain/graph.js";
import type {
  GraphRepository,
  GraphTemplate,
  GraphTransactions,
} from "./graph-ports.js";
import type { OntologyRepository, Page } from "./ports.js";

export interface CreateGraphInput {
  orgId: Id;
  namespaceId: Id;
  namespacePublicId: string;
  name: string;
  description: string;
  createdBy: Id;
  template: GraphTemplate | undefined;
}

export class GraphService {
  constructor(
    private readonly graphs: GraphRepository,
    private readonly transactions: GraphTransactions,
  ) {}

  /** One transaction: customer ontology, template, graph row and initial EOV binding. */
  create(input: CreateGraphInput): Promise<KnowledgeGraph> {
    return this.transactions.run(async ({ graphs, ontologies, binding }) => {
      const mounted = await graphs.findByNamespaceId(input.namespaceId);
      if (mounted !== undefined) {
        // shortcut: an archived graph keeps its namespace occupied; revisit if re-mount must be allowed.
        throw new AppError("graph_namespace_conflict", 409, "graph_namespace_conflict");
      }
      const duplicate = await graphs.findByOrgName(input.orgId, input.name);
      if (duplicate !== undefined) {
        throw new AppError("conflict", 409, "graph name already exists");
      }
      const ontology = await ontologies.insertCustomerOntology({
        orgId: input.orgId,
        name: `graph:${input.namespacePublicId}`,
      });
      if (input.template !== undefined) {
        await applyTemplate(ontologies, ontology.id, input.template);
      }
      const graph = await graphs.insert({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        ontologyId: ontology.id,
        name: input.name,
        description: input.description,
        createdBy: input.createdBy,
      });
      await binding.rebind(graph, "initial", input.createdBy);
      return graph;
    });
  }

  async get(orgId: Id, publicId: string): Promise<KnowledgeGraph> {
    return requireGraph(this.graphs, orgId, publicId);
  }

  list(input: {
    orgId: Id;
    namespaceIds: Id[];
    cursor: string | undefined;
    limit: number;
  }): Promise<Page<KnowledgeGraph>> {
    return this.graphs.list({
      orgId: input.orgId,
      namespaceIds: input.namespaceIds,
      cursor: input.cursor,
      limit: clampLimit(input.limit),
    });
  }

  update(
    orgId: Id,
    publicId: string,
    patch: {
      name?: string;
      description?: string;
      preventSelfReview?: boolean;
      requireReviewerRole?: GraphReviewerRole;
    },
  ): Promise<KnowledgeGraph> {
    return this.transactions.run(async ({ graphs }) => {
      if (patch.name !== undefined) {
        const duplicate = await graphs.findByOrgName(orgId, patch.name);
        if (duplicate !== undefined && duplicate.publicId !== publicId) {
          throw new AppError("conflict", 409, "graph name already exists");
        }
      }
      const updated = await graphs.update({
        orgId,
        publicId,
        name: patch.name,
        description: patch.description,
        status: undefined,
        preventSelfReview: patch.preventSelfReview,
        requireReviewerRole: patch.requireReviewerRole,
      });
      if (updated === undefined) {
        throw new AppError("not_found", 404, "graph not found");
      }
      return updated;
    });
  }

  /** Archiving hides the graph only; the namespace and its knowledge stay active. */
  archive(orgId: Id, publicId: string): Promise<void> {
    return this.transactions.run(async ({ graphs }) => {
      const graph = await requireGraph(graphs, orgId, publicId);
      if (graph.status === "archived") {
        return;
      }
      await graphs.update({
        orgId,
        publicId,
        name: undefined,
        description: undefined,
        status: "archived",
        preventSelfReview: undefined,
        requireReviewerRole: undefined,
      });
    });
  }
}

export async function requireGraph(
  graphs: GraphRepository,
  orgId: Id,
  publicId: string,
): Promise<KnowledgeGraph> {
  const graph = await graphs.findByPublicId(orgId, publicId);
  if (graph === undefined) {
    throw new AppError("not_found", 404, "graph not found");
  }
  return graph;
}

export async function applyTemplate(
  ontologies: OntologyRepository,
  ontologyId: Id,
  template: GraphTemplate,
): Promise<void> {
  for (const tag of template.tags) {
    await ontologies.createClass({
      ontologyId,
      name: tag.name,
      description: tag.description ?? "",
      properties: tag.properties ?? [],
    });
  }
  const classes = await ontologies.listClasses(ontologyId);
  const byName = new Map(classes.map((item) => [item.name, item.id]));
  for (const edge of template.edges) {
    const subjectClassId = edge.source === undefined ? null : byName.get(edge.source) ?? null;
    const objectClassId = edge.target === undefined ? null : byName.get(edge.target) ?? null;
    await ontologies.createRelation({
      ontologyId,
      name: edge.name,
      subjectClassId,
      objectClassId,
    });
  }
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return 50;
  return Math.min(Math.max(limit, 1), 200);
}
