import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { KnowledgeGraph } from "../domain/graph.js";
import type {
  GraphRepository,
  GraphTemplate,
  GraphTransactions,
} from "./graph-ports.js";
import type { OntologyRepository, Page } from "./ports.js";

export interface CreateGraphInput {
  orgId: Id;
  workspacePublicId: string;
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

  /** One transaction: space, customer ontology, template and graph row. */
  create(input: CreateGraphInput): Promise<KnowledgeGraph> {
    return this.transactions.run(async ({ graphs, spaces, ontologies }) => {
      const duplicate = await graphs.findByOrgName(input.orgId, input.name);
      if (duplicate !== undefined) {
        throw new AppError("conflict", 409, "graph name already exists");
      }
      const space = await spaces.create({
        orgId: input.orgId,
        workspacePublicId: input.workspacePublicId,
        name: input.name,
        type: "graph",
        createdBy: input.createdBy,
        ...(input.description === "" ? {} : { description: input.description }),
      });
      const ontology = await ontologies.insertCustomerOntology({
        orgId: input.orgId,
        name: `graph:${space.publicId}`,
      });
      if (input.template !== undefined) {
        await applyTemplate(ontologies, ontology.id, input.template);
      }
      return graphs.insert({
        orgId: input.orgId,
        spaceId: space.id,
        ontologyId: ontology.id,
        name: input.name,
        description: input.description,
        createdBy: input.createdBy,
      });
    });
  }

  async get(orgId: Id, publicId: string): Promise<KnowledgeGraph> {
    return requireGraph(this.graphs, orgId, publicId);
  }

  list(input: {
    orgId: Id;
    spaceIds: Id[];
    workspacePublicId: string | undefined;
    cursor: string | undefined;
    limit: number;
  }): Promise<Page<KnowledgeGraph>> {
    return this.graphs.list({
      orgId: input.orgId,
      spaceIds: input.spaceIds,
      workspacePublicId: input.workspacePublicId,
      cursor: input.cursor,
      limit: clampLimit(input.limit),
    });
  }

  update(
    orgId: Id,
    publicId: string,
    patch: { name?: string; description?: string },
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
      });
      if (updated === undefined) {
        throw new AppError("not_found", 404, "graph not found");
      }
      return updated;
    });
  }

  /** Archiving hides the graph and its space; documents and knowledge stay. */
  archive(orgId: Id, publicId: string): Promise<void> {
    return this.transactions.run(async ({ graphs, spaces }) => {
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
      });
      await spaces.archive({ orgId, spaceId: graph.spaceId });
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
